import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, ne } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { dateInZone, daysBetween, formatDateTime } from '../../common/dates';
import { AppError, Errors, FieldErrors } from '../../common/errors';
import { deepDiff } from '../../common/money';
import { maskEmail } from '../../common/patterns';
import { DB, type Db } from '../../db/db.module';
import { Mailer } from '../../infra/mail/mailer';
import { roles } from '../access/access.schema';
import { AuditService } from '../audit/audit.service';
import { FilesService } from '../files/files.service';
import { describeDevice } from '../auth/device';
import { SessionService } from '../auth/session.service';
import { branches } from '../settings/settings.schema';
import { SocietyPolicy } from '../settings/society-policy';
import type { UpdateMyProfileInput } from './me.dto';
import { NOTIFICATION_CHANNELS, NOTIFICATION_EVENTS, type ChannelChoice } from './notification-events';
import { START_PAGES, startPagesFor } from './staff-rules';
import { staff, staffCredentials, staffNotificationPreferences } from './staff.schema';

type Meta = { ip?: string | null; userAgent?: string | null; sessionId?: string | null };
type Obj = Record<string, unknown>;

const LANGUAGES = [
  { value: 'en', label: 'English', available: true },
  { value: 'hi', label: 'हिन्दी (Hindi)', available: false },
];
/** "Change it every 90 days" on the Security screen: a reminder, not enforced. */
const PASSWORD_CHANGE_EVERY_DAYS = 90;
const nothingToUpdate = () => new AppError(HttpStatus.BAD_REQUEST, 'NOTHING_TO_UPDATE', 'Change at least one setting.');
const defined = <T extends Obj>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/**
 * Settings → Your account: the signed-in person's own profile, security, signed-in devices and
 * notification choices. Role and branch are never changed here.
 */
@Injectable()
export class MeService {
  private readonly logger = new Logger('MeService');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(Mailer) private readonly mailer: Mailer,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
    @Inject(FilesService) private readonly files: FilesService,
  ) {}

  private actor(a: AuthContext) {
    return { type: 'staff' as const, id: a.staff.id, name: a.staff.fullName, role: a.staff.roleCode };
  }

  // ── My profile ─────────────────────────────────────────────────────────────────────────────
  private async row(staffId: string) {
    const [r] = await this.db
      .select({
        staffNo: staff.staffNo,
        username: staff.username,
        fullName: staff.fullName,
        nameOnReceipts: staff.nameOnReceipts,
        mobile: staff.mobile,
        email: staff.email,
        roleCode: staff.roleCode,
        roleName: roles.name,
        branchId: staff.branchId,
        branchName: branches.name,
        joiningDate: staff.joiningDate,
        language: staff.language,
        startPage: staff.startPage,
        signInAlerts: staff.signInAlerts,
      })
      .from(staff)
      .innerJoin(roles, eq(roles.code, staff.roleCode))
      .innerJoin(branches, eq(branches.id, staff.branchId))
      .where(eq(staff.id, staffId))
      .limit(1);
    return r;
  }

  async profile(auth: AuthContext) {
    const r = await this.row(auth.staff.id);
    return {
      staffNo: r.staffNo,
      username: r.username,
      fullName: r.fullName,
      nameOnReceipts: r.nameOnReceipts,
      mobile: r.mobile,
      email: r.email,
      role: { code: r.roleCode, name: r.roleName },
      branch: { id: r.branchId, name: r.branchName },
      joiningDate: r.joiningDate,
      language: r.language,
      startPage: r.startPage,
      photoUrl: await this.files.photoUrl('staff', auth.staff.id, 'profile_photo'),
      options: { language: LANGUAGES, startPage: startPagesFor(auth.permissions) },
    };
  }

  async updateProfile(auth: AuthContext, input: UpdateMyProfileInput, meta: Meta) {
    const changes = defined(input);
    if (!Object.keys(changes).length) throw nothingToUpdate();
    if (changes.startPage && !startPagesFor(auth.permissions).some((p) => p.value === changes.startPage)) {
      throw new FieldErrors({ startPage: `You can't open ${START_PAGES.find((p) => p.value === changes.startPage)!.label}` });
    }
    const before = await this.row(auth.staff.id);
    const d = deepDiff(before as Obj, changes as Obj);
    if (Object.keys(d.after).length) {
      await this.db.transaction(async (tx) => {
        if (d.after.email) {
          const [taken] = await tx.select({ id: staff.id }).from(staff).where(and(eq(staff.email, d.after.email as string), ne(staff.id, auth.staff.id))).limit(1);
          if (taken) throw new FieldErrors({ email: 'Another staff member already uses this email' }, HttpStatus.CONFLICT);
        }
        await tx.update(staff).set({ ...(d.after as Partial<typeof staff.$inferInsert>), updatedAt: this.clock.now() }).where(eq(staff.id, auth.staff.id));
        await this.audit.record({ action: 'staff.self_updated', module: 'staff', actor: this.actor(auth), record: { type: 'staff', id: before.staffNo }, before: d.before, after: d.after, request: meta }, tx);
      });
      if (d.after.email) this.tellOldAddress(before, d.after.email as string);
    }
    return this.profile(auth);
  }

  /** The old address hears about an email change, in case someone else made it. */
  private tellOldAddress(before: { fullName: string; staffNo: string; email: string }, newEmail: string) {
    const text = [
      `Hello ${before.fullName},`,
      '',
      `The email on your JSK staff account (${before.staffNo}) was changed to ${maskEmail(newEmail)} on ${formatDateTime(this.clock.now(), this.clock.timeZone)} (India time).`,
      'Sign-in codes now go to the new address.',
      '',
      "If you didn't make this change, tell the super admin right away.",
    ].join('\n');
    void this.mailer.send({ to: before.email, subject: 'Your JSK sign-in email was changed', text }).catch((e: Error) => this.logger.warn(`Email-change notice to ${maskEmail(before.email)} failed: ${e.message}`));
  }

  // ── Security & login ───────────────────────────────────────────────────────────────────────
  async security(auth: AuthContext) {
    const [[cred], r] = await Promise.all([
      this.db.select({ changedAt: staffCredentials.changedAt, mustChange: staffCredentials.mustChange }).from(staffCredentials).where(eq(staffCredentials.staffId, auth.staff.id)).limit(1),
      this.row(auth.staff.id),
    ]);
    return {
      password: {
        changedAt: cred.changedAt.toISOString(),
        daysSinceChange: Math.max(0, daysBetween(dateInZone(cred.changedAt, this.clock.timeZone), this.clock.today())),
        changeEveryDays: PASSWORD_CHANGE_EVERY_DAYS,
        temporary: cred.mustChange,
      },
      twoStepLogin: { enabled: true as const, required: true as const, channel: 'email' as const, sentTo: maskEmail(r.email) },
      signInAlerts: { enabled: r.signInAlerts, channel: 'email' as const },
      topUpOtp: auth.permissions.has('limits.topup') ? await this.policy.topUpRequiresOtp() : null,
    };
  }

  async updateSecurity(auth: AuthContext, input: { signInAlerts?: boolean; twoStepLogin?: boolean }, meta: Meta) {
    if (input.signInAlerts === undefined && input.twoStepLogin === undefined) throw nothingToUpdate();
    if (input.twoStepLogin === false) {
      throw new FieldErrors({ twoStepLogin: auth.staff.roleCode === 'SUPER_ADMIN' ? 'Super admin accounts must use two-step login' : 'Two-step login is required for every staff account' });
    }
    if (input.signInAlerts !== undefined) {
      const before = await this.row(auth.staff.id);
      if (before.signInAlerts !== input.signInAlerts) {
        await this.db.transaction(async (tx) => {
          await tx.update(staff).set({ signInAlerts: input.signInAlerts, updatedAt: this.clock.now() }).where(eq(staff.id, auth.staff.id));
          await this.audit.record(
            { action: 'staff.security_updated', module: 'staff', actor: this.actor(auth), record: { type: 'staff', id: before.staffNo }, before: { signInAlerts: before.signInAlerts }, after: { signInAlerts: input.signInAlerts }, request: meta },
            tx,
          );
        });
      }
    }
    return this.security(auth);
  }

  // ── Where you're signed in ─────────────────────────────────────────────────────────────────
  async sessionsList(auth: AuthContext) {
    const rows = await this.sessions.listActive({ type: 'staff', id: auth.staff.id });
    const list = rows.map((s) => ({
      id: s.id,
      current: s.id === auth.sessionId,
      device: describeDevice(s.userAgent),
      ip: s.ip,
      startedAt: s.createdAt.toISOString(),
      lastSeenAt: s.lastSeenAt.toISOString(),
    }));
    return { sessions: [...list.filter((s) => s.current), ...list.filter((s) => !s.current)] };
  }

  async signOutSession(auth: AuthContext, sessionId: string, meta: Meta) {
    if (sessionId === auth.sessionId) throw new AppError(HttpStatus.CONFLICT, 'USE_LOGOUT', 'Use Log out to end this session.');
    if (!(await this.sessions.revokeOwn({ type: 'staff', id: auth.staff.id }, sessionId, 'signed_out_from_settings'))) throw Errors.notFound('Session');
    await this.audit.record({ action: 'auth.session.signed_out', module: 'auth', actor: this.actor(auth), record: { type: 'session', id: sessionId }, request: meta });
  }

  async signOutOthers(auth: AuthContext, meta: Meta) {
    const signedOut = await this.sessions.revokeAllFor({ type: 'staff', id: auth.staff.id }, 'signed_out_from_settings', auth.sessionId);
    await this.audit.record({ action: 'auth.session.signed_out_others', module: 'auth', actor: this.actor(auth), after: { signedOut }, request: meta });
    return { signedOut };
  }

  // ── Notification preferences ───────────────────────────────────────────────────────────────
  private async choices(staffId: string): Promise<Record<string, ChannelChoice>> {
    const rows = await this.db.select().from(staffNotificationPreferences).where(eq(staffNotificationPreferences.staffId, staffId));
    return Object.fromEntries(
      NOTIFICATION_EVENTS.map((e) => {
        const r = rows.find((x) => x.eventCode === e.code);
        return [e.code, r ? { inApp: r.inApp, sms: r.sms, email: r.email } : { ...e.defaults }];
      }),
    );
  }

  async preferences(auth: AuthContext) {
    const [choices, withdrawalApprovalAbovePaise] = await Promise.all([this.choices(auth.staff.id), this.policy.withdrawalApprovalAbovePaise()]);
    return {
      channels: NOTIFICATION_CHANNELS.map((c) => ({ ...c })),
      events: NOTIFICATION_EVENTS.map((e) => ({ code: e.code, label: e.label({ withdrawalApprovalAbovePaise }), ...choices[e.code] })),
    };
  }

  async updatePreferences(auth: AuthContext, events: ({ code: string } & ChannelChoice)[], meta: Meta) {
    if (!events.length) throw nothingToUpdate();
    const current = await this.choices(auth.staff.id);
    const after = Object.fromEntries(events.map(({ code, ...c }) => [code, c]));
    const d = deepDiff(Object.fromEntries(events.map((e) => [e.code, current[e.code]])), after);
    if (Object.keys(d.after).length) {
      const now = this.clock.now();
      await this.db.transaction(async (tx) => {
        for (const { code, ...c } of events) {
          await tx
            .insert(staffNotificationPreferences)
            .values({ staffId: auth.staff.id, eventCode: code, ...c, updatedAt: now })
            .onConflictDoUpdate({ target: [staffNotificationPreferences.staffId, staffNotificationPreferences.eventCode], set: { ...c, updatedAt: now } });
        }
        await this.audit.record({ action: 'staff.notification_preferences_updated', module: 'staff', actor: this.actor(auth), record: { type: 'staff', id: auth.staff.staffNo }, before: d.before, after: d.after, request: meta }, tx);
      });
    }
    return this.preferences(auth);
  }
}
