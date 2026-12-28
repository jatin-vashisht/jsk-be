import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Clock } from '../../common/clock';
import { AppError } from '../../common/errors';
import { maskEmail } from '../../common/patterns';
import { ENV, type Env } from '../../config/env';
import { DB, type Db } from '../../db/db.module';
import { otpChallenges, type OtpPurpose, type SubjectType } from './auth.schema';
import { otpSmsText, smsAllowed, SmsSender, toE164 } from '../../infra/sms/sms';
import { OtpSender } from './otp-sender';

type Challenge = typeof otpChallenges.$inferSelect;

export type IssueOtp = {
  subject: { type: SubjectType; id: string; name: string };
  purpose: OtpPurpose;
  destination: string; // the email (always sent: the fallback)
  /** Also texted when SMS is on (SMS_DRIVER) and the number may be texted (SMS_ONLY_TO). */
  mobile?: string | null;
  context?: Record<string, unknown>;
  actionText?: string;
  ip?: string | null;
};

const otpError = (status: HttpStatus, code: string, message: string, details?: Record<string, unknown>) => new AppError(status, code, message, details);

/** Masks "krishna.v@jsk.test" → "k•••@jsk.test" and "9811045672" → "+91 98XXX XX672". */
export function maskDestination(destination: string): string {
  if (destination.includes('@')) return maskEmail(destination);
  const d = destination.replace(/\D/g, '').slice(-10);
  return `+91 ${d.slice(0, 2)}XXX XX${d.slice(-3)}`;
}

/**
 * One-time codes for login and approvals. The code is stored only as a hash bound to the
 * challenge id, expires after OTP_TTL_SECONDS, allows OTP_MAX_ATTEMPTS tries and is single-use.
 */
@Injectable()
export class OtpService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(OtpSender) private readonly sender: OtpSender,
    @Inject(SmsSender) private readonly sms: SmsSender,
  ) {}

  private readonly logger = new Logger('Otp');

  private newCode(): string {
    return this.env.OTP_PROVIDER === 'mock' ? this.env.OTP_MOCK_CODE : String(randomInt(0, 1_000_000)).padStart(6, '0');
  }

  private hash(challengeId: string, code: string): string {
    return createHash('sha256').update(`${challengeId}:${code}`).digest('hex');
  }

  private expiry(): Date {
    return new Date(this.clock.now().getTime() + this.env.OTP_TTL_SECONDS * 1000);
  }

  async issue(input: IssueOtp) {
    const code = this.newCode();
    const [challenge] = await this.db
      .insert(otpChallenges)
      .values({
        subjectType: input.subject.type,
        subjectId: input.subject.id,
        purpose: input.purpose,
        channel: this.sender.channel,
        provider: this.sender.provider,
        destinationMasked: maskDestination(input.destination),
        context: { ...(input.context ?? {}), destination: input.destination, mobile: input.mobile ?? null, recipientName: input.subject.name, actionText: input.actionText ?? null },
        expiresAt: this.expiry(),
        lastSentAt: this.clock.now(),
        ip: input.ip ?? null,
      })
      .returning();
    await this.db.update(otpChallenges).set({ codeHash: this.hash(challenge.id, code) }).where(eq(otpChallenges.id, challenge.id));
    return this.publicView(await this.deliver(challenge, code));
  }

  async resend(challengeId: string) {
    const c = await this.find(challengeId);
    this.assertUsable(c);
    const now = this.clock.now();
    const waitMs = c.lastSentAt.getTime() + this.env.OTP_RESEND_AFTER_SECONDS * 1000 - now.getTime();
    if (waitMs > 0) {
      throw otpError(HttpStatus.TOO_MANY_REQUESTS, 'OTP_RESEND_TOO_SOON', 'Please wait before asking for a new code.', { retryAfterSeconds: Math.ceil(waitMs / 1000) });
    }
    if (c.resendCount >= this.env.OTP_MAX_RESENDS) {
      throw otpError(HttpStatus.TOO_MANY_REQUESTS, 'OTP_RESEND_LIMIT', c.purpose === 'approval' ? 'Too many codes sent. Start the approval again.' : 'Too many codes sent. Start signing in again.');
    }
    const code = this.newCode();
    const [updated] = await this.db
      .update(otpChallenges)
      .set({ codeHash: this.hash(c.id, code), expiresAt: this.expiry(), attempts: 0, resendCount: c.resendCount + 1, lastSentAt: now })
      .where(eq(otpChallenges.id, c.id))
      .returning();
    return this.publicView(await this.deliver(updated, code));
  }

  /** The challenge for `purpose`, without using it (approvals check what it was issued for first). */
  async peek(challengeId: string, purpose: OtpPurpose): Promise<Challenge> {
    const c = await this.find(challengeId, purpose);
    if (c.purpose !== purpose) throw this.invalidChallenge(purpose);
    return c;
  }

  /** Checks the code; on success marks the challenge used and returns it. */
  async verify(challengeId: string, code: string, purpose: OtpPurpose): Promise<Challenge> {
    const c = await this.peek(challengeId, purpose);
    this.assertUsable(c);
    const expected = Buffer.from(c.codeHash ?? '', 'hex');
    const given = Buffer.from(this.hash(c.id, code), 'hex');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      const attempts = c.attempts + 1;
      await this.db.update(otpChallenges).set({ attempts }).where(eq(otpChallenges.id, c.id));
      const left = this.env.OTP_MAX_ATTEMPTS - attempts;
      if (left <= 0) throw this.tooManyAttempts(c.purpose);
      throw otpError(HttpStatus.UNAUTHORIZED, 'OTP_INVALID', 'That code is not right. Please check and try again.', { attemptsLeft: left });
    }
    const [used] = await this.db.update(otpChallenges).set({ consumedAt: this.clock.now() }).where(eq(otpChallenges.id, c.id)).returning();
    return used;
  }

  private async find(id: string, purpose?: OtpPurpose): Promise<Challenge> {
    const [c] = await this.db.select().from(otpChallenges).where(eq(otpChallenges.id, id)).limit(1);
    if (!c) throw this.invalidChallenge(purpose);
    return c;
  }

  private assertUsable(c: Challenge) {
    const again = c.purpose === 'approval' ? 'Ask for a new code.' : 'Start signing in again.';
    if (c.consumedAt) throw otpError(HttpStatus.UNAUTHORIZED, 'OTP_ALREADY_USED', `This code has already been used. ${again}`);
    if (c.attempts >= this.env.OTP_MAX_ATTEMPTS) throw this.tooManyAttempts(c.purpose);
    if (c.expiresAt.getTime() <= this.clock.now().getTime()) throw otpError(HttpStatus.UNAUTHORIZED, 'OTP_EXPIRED', 'This code has expired. Ask for a new one.');
  }

  private tooManyAttempts(purpose: OtpPurpose) {
    return otpError(HttpStatus.TOO_MANY_REQUESTS, 'OTP_TOO_MANY_ATTEMPTS', purpose === 'approval' ? 'Too many wrong codes. Ask for a new code.' : 'Too many wrong codes. Start signing in again.');
  }

  private invalidChallenge(purpose?: OtpPurpose) {
    return otpError(HttpStatus.UNAUTHORIZED, 'OTP_CHALLENGE_INVALID', purpose === 'approval' ? 'This approval code is not valid any more. Ask for a new one.' : 'This sign-in attempt is not valid any more. Start again.');
  }

  /**
   * Sends the code by SMS (when on and allowed) and by email at the same time. Email is the fallback: a failed SMS
   * is logged and the email still goes; the request fails only when no channel delivered. The channels that
   * worked are kept on the challenge, so the screen names exactly where the code went.
   */
  private async deliver(c: Challenge, code: string): Promise<Challenge> {
    const ctx = (c.context ?? {}) as { destination?: string; mobile?: string | null; recipientName?: string; actionText?: string | null };
    const minutes = Math.round(this.env.OTP_TTL_SECONDS / 60);
    const mobile = ctx.mobile ?? '';
    const textIt = this.sms.enabled && !!toE164(mobile) && smsAllowed(mobile, this.env.SMS_ONLY_TO);
    const [sms, email] = await Promise.allSettled([
      textIt ? this.sms.send({ to: mobile, template: 'otp', text: otpSmsText(code, c.purpose === 'approval' ? 'approval' : 'login', minutes) }) : Promise.reject(new Error('not texted')),
      ctx.destination ? this.sender.send({ to: ctx.destination, code, purpose: c.purpose, recipientName: ctx.recipientName ?? '', expiresInMinutes: minutes, actionText: ctx.actionText ?? undefined }) : Promise.reject(new Error('no email on file')),
    ]);
    if (textIt && sms.status === 'rejected') this.logger.warn(`SMS code to ${maskDestination(mobile)} failed (email still sent): ${(sms.reason as Error).message}`);
    if (email.status === 'rejected') {
      if (sms.status !== 'fulfilled' && !ctx.destination) throw otpError(HttpStatus.UNPROCESSABLE_ENTITY, 'OTP_NO_CHANNEL', "We can't send you a code: there's no email on your record and SMS isn't available. Please ask the society office.");
      if (sms.status !== 'fulfilled') throw email.reason;
      this.logger.warn(`Email code to ${maskDestination(ctx.destination ?? '')} failed (SMS sent): ${(email.reason as Error).message}`);
    }
    const channels = [...(sms.status === 'fulfilled' ? (['sms'] as const) : []), ...(email.status === 'fulfilled' ? (['email'] as const) : [])];
    const destinations: Record<string, string> = {};
    if (channels.includes('sms')) destinations.sms = maskDestination(mobile);
    if (channels.includes('email')) destinations.email = maskDestination(ctx.destination ?? '');
    const [saved] = await this.db
      .update(otpChallenges)
      .set({ channel: channels[0], destinationMasked: Object.values(destinations).join(' and '), context: { ...ctx, channels, destinations } })
      .where(eq(otpChallenges.id, c.id))
      .returning();
    return saved;
  }

  private publicView(c: Challenge) {
    const ctx = (c.context ?? {}) as { channels?: string[]; destinations?: Record<string, string> };
    return {
      challengeId: c.id,
      channel: c.channel,
      channels: ctx.channels ?? [c.channel],
      destinations: ctx.destinations ?? { [c.channel]: c.destinationMasked },
      destinationMasked: c.destinationMasked,
      expiresInSeconds: this.env.OTP_TTL_SECONDS,
      resendAfterSeconds: this.env.OTP_RESEND_AFTER_SECONDS,
    };
  }
}
