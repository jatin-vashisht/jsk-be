import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../common/clock';
import { formatDateTime } from '../../common/dates';
import { AppError } from '../../common/errors';
import { maskEmail } from '../../common/patterns';
import { Mailer } from '../../infra/mail/mailer';
import { ENV, type Env } from '../../config/env';
import { AccessService } from '../access/access.service';
import { AuditService } from '../audit/audit.service';
import { OtpService } from './otp.service';
import { FieldErrors } from '../../common/errors';
import { loginHoursLabel, withinLoginHours, type LoginHoursPreset } from '../staff/staff-rules';
import { describeDevice, newDeviceAlertText } from './device';
import { KnownDevices } from './known-devices';
import { dummyHash, hashPassword, verifyPassword } from './password';
import { SessionService } from './session.service';
import { StaffDirectory, type StaffRecord } from './staff-directory';

export type RequestMeta = { ip?: string | null; userAgent?: string | null; sessionId?: string | null };
export const NEW_DEVICE_SUBJECT = 'New sign-in to your JSK account';

const invalidCredentials = () => new AppError(HttpStatus.UNAUTHORIZED, 'INVALID_CREDENTIALS', 'Staff ID/username or password is incorrect.');

/**
 * Staff sign-in: password (argon2id, lockout after N failures) → OTP challenge → session.
 * Signing in from a browser the person hasn't used before emails them (Settings → Security → sign-in alerts).
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger('AuthService');

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(StaffDirectory) private readonly directory: StaffDirectory,
    @Inject(OtpService) private readonly otp: OtpService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(KnownDevices) private readonly devices: KnownDevices,
    @Inject(Mailer) private readonly mailer: Mailer,
  ) {}

  private actor(s: StaffRecord) {
    return { type: 'staff' as const, id: s.id, name: s.fullName, role: s.roleCode };
  }

  async startStaffLogin(login: string, password: string, meta: RequestMeta) {
    const s = await this.directory.findByLogin(login);
    const creds = s ? await this.directory.credentials(s.id) : null;
    if (!s || !creds) {
      await verifyPassword(await dummyHash(), password); // same timing as a real check
      await this.audit.record({ action: 'auth.login.failed', module: 'auth', actor: { type: 'anonymous', name: login.slice(0, 64) }, reason: 'unknown_user', request: meta });
      throw invalidCredentials();
    }

    const now = this.clock.now();
    if (creds.lockedUntil && creds.lockedUntil.getTime() > now.getTime()) {
      const minutes = Math.ceil((creds.lockedUntil.getTime() - now.getTime()) / 60_000);
      throw new AppError(HttpStatus.LOCKED, 'ACCOUNT_LOCKED', `Too many wrong passwords. Try again in ${minutes} minutes or ask the super admin to reset it.`, { retryAfterMinutes: minutes });
    }

    if (!(await verifyPassword(creds.passwordHash, password))) {
      const failed = creds.failedCount + 1;
      const lock = failed >= this.env.LOGIN_MAX_FAILED_PASSWORDS ? new Date(now.getTime() + this.env.LOGIN_LOCK_MINUTES * 60_000) : null;
      await this.directory.recordPasswordFailure(s.id, lock ? 0 : failed, lock);
      await this.audit.record({ action: lock ? 'auth.login.locked' : 'auth.login.failed', module: 'auth', actor: this.actor(s), reason: 'wrong_password', request: meta });
      throw invalidCredentials();
    }

    if (creds.failedCount > 0 || creds.lockedUntil) await this.directory.clearPasswordFailures(s.id);
    if (s.status !== 'active') {
      await this.audit.record({ action: 'auth.login.refused', module: 'auth', actor: this.actor(s), reason: `status_${s.status}`, request: meta });
      throw new AppError(HttpStatus.FORBIDDEN, 'ACCOUNT_DISABLED', 'This staff account is disabled. Contact the super admin.');
    }
    if (creds.mustChange && creds.tempPasswordExpiresAt && creds.tempPasswordExpiresAt.getTime() <= now.getTime()) {
      await this.audit.record({ action: 'auth.login.refused', module: 'auth', actor: this.actor(s), reason: 'temp_password_expired', request: meta });
      throw new AppError(HttpStatus.UNAUTHORIZED, 'TEMP_PASSWORD_EXPIRED', 'This temporary password has expired. Ask the super admin to reset it.');
    }
    if (!withinLoginHours(s.loginHours, now, this.clock.timeZone)) {
      await this.audit.record({ action: 'auth.login.refused', module: 'auth', actor: this.actor(s), reason: 'outside_login_hours', request: meta });
      throw AuthService.outsideHours(s.loginHours!);
    }

    const challenge = await this.otp.issue({ subject: { type: 'staff', id: s.id, name: s.fullName }, purpose: 'login', destination: s.email, mobile: s.mobile, ip: meta.ip });
    await this.audit.record({ action: 'auth.login.password_ok', module: 'auth', actor: this.actor(s), record: { type: 'otp_challenge', id: challenge.challengeId }, request: meta });
    return challenge;
  }

  async resendOtp(challengeId: string) {
    return this.otp.resend(challengeId);
  }

  async verifyStaffOtp(challengeId: string, code: string, meta: RequestMeta & { deviceId: string }) {
    const challenge = await this.otp.verify(challengeId, code, 'login');
    const s = await this.directory.findById(challenge.subjectId);
    if (!s || s.status !== 'active') throw new AppError(HttpStatus.FORBIDDEN, 'ACCOUNT_DISABLED', 'This staff account is disabled. Contact the super admin.');
    const { token, session } = await this.sessions.create({ type: 'staff', id: s.id }, meta);
    const request = { ip: meta.ip, userAgent: meta.userAgent, sessionId: session.id };
    await this.audit.record({ action: 'auth.login.succeeded', module: 'auth', actor: this.actor(s), otpVerified: true, request });
    await this.noteDevice(s, meta.deviceId, request);
    const permissions = await this.access.permissionsFor(s.id, s.roleCode);
    return { token, session, profile: AuthService.profile(s, permissions) };
  }

  /** Remembers the browser; a new one (when the person has signed in elsewhere before) gets an email alert. */
  private async noteDevice(s: StaffRecord, deviceId: string, request: RequestMeta) {
    const { label } = describeDevice(request.userAgent);
    const { isNew, hadOthers } = await this.devices.seen({ type: 'staff', id: s.id }, deviceId, label);
    if (!isNew) return;
    const alerted = hadOthers && s.signInAlerts;
    await this.audit.record({ action: 'auth.login.new_device', module: 'auth', actor: this.actor(s), after: { device: label, alerted }, request });
    if (!alerted) return;
    const text = newDeviceAlertText({ fullName: s.fullName, staffNo: s.staffNo, device: label, when: formatDateTime(this.clock.now(), this.clock.timeZone), ip: request.ip });
    // Sent in the background: a slow or failing mail server must never hold up a sign-in.
    void this.mailer.send({ to: s.email, subject: NEW_DEVICE_SUBJECT, text }).catch((e: Error) => this.logger.warn(`New-device alert to ${maskEmail(s.email)} failed: ${e.message}`));
  }

  async logout(sessionId: string, staffRecord: { id: string; fullName: string; roleCode: string }, meta: RequestMeta) {
    await this.sessions.revoke(sessionId, 'logout');
    await this.audit.record({ action: 'auth.logout', module: 'auth', actor: { type: 'staff', id: staffRecord.id, name: staffRecord.fullName, role: staffRecord.roleCode }, request: { ...meta, sessionId } });
  }

  /** Settings → Security → Change password. Keeps this session, ends all others. */
  async changePassword(auth: { sessionId: string; staff: { id: string; fullName: string; roleCode: string } }, current: string, next: string, meta: RequestMeta) {
    const creds = await this.directory.credentials(auth.staff.id);
    if (!creds || !(await verifyPassword(creds.passwordHash, current))) {
      throw new FieldErrors({ current: 'Your current password is not right' });
    }
    await this.directory.setPassword(auth.staff.id, await hashPassword(next), this.clock.now());
    const otherSessionsSignedOut = await this.sessions.revokeAllFor({ type: 'staff', id: auth.staff.id }, 'password_changed', auth.sessionId);
    await this.audit.record({
      action: 'auth.password.changed',
      module: 'auth',
      actor: { type: 'staff', id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleCode },
      after: { otherSessionsSignedOut, wasTemporary: creds.mustChange },
      request: meta,
    });
    return { changed: true, otherSessionsSignedOut };
  }

  static outsideHours(preset: LoginHoursPreset) {
    return new AppError(HttpStatus.FORBIDDEN, 'OUTSIDE_LOGIN_HOURS', `You can sign in ${loginHoursLabel(preset)}.`);
  }

  /** The `/auth/me` body (also returned after OTP verification). */
  static profile(s: Omit<StaffRecord, 'status' | 'tempPasswordExpiresAt' | 'signInAlerts' | 'mobile'>, permissions: Set<string>) {
    return {
      user: {
        id: s.id,
        staffNo: s.staffNo,
        username: s.username,
        fullName: s.fullName,
        email: s.email,
        role: { code: s.roleCode, name: s.roleName },
        branch: { id: s.branchId, name: s.branchName },
        counterLabel: s.counterLabel,
        startPage: s.startPage,
      },
      mustChangePassword: s.mustChangePassword,
      permissions: [...permissions].sort(),
    };
  }
}
