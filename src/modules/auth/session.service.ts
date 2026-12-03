import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gt, isNull, ne } from 'drizzle-orm';
import { Clock } from '../../common/clock';
import { ENV, type Env } from '../../config/env';
import { DB, type Db } from '../../db/db.module';
import { SocietyPolicy } from '../settings/society-policy';
import { sessions, type SubjectType } from './auth.schema';

type Session = typeof sessions.$inferSelect;
type Subject = { type: SubjectType; id: string };

/** Only write `last_seen_at` again after this long, so busy screens don't write on every request. */
const TOUCH_EVERY_MS = 60_000;

/**
 * Server-side sessions: the browser holds a random 256-bit token in an HttpOnly cookie; the DB
 * stores only its SHA-256. The idle timeout is the society's "Sign out after inactivity" setting and
 * is checked against `last_seen_at` on every request, so changing the setting applies at once.
 * The absolute limit (SESSION_ABSOLUTE_HOURS) never moves.
 */
@Injectable()
export class SessionService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
  ) {}

  static hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private async idleMs(): Promise<number> {
    return (await this.policy.inactivityMinutes()) * 60_000;
  }

  async create(subject: Subject, meta: { ip?: string | null; userAgent?: string | null }) {
    const token = randomBytes(32).toString('base64url');
    const now = this.clock.now();
    const [session] = await this.db
      .insert(sessions)
      .values({
        subjectType: subject.type,
        subjectId: subject.id,
        tokenHash: SessionService.hashToken(token),
        ip: meta.ip ?? null,
        userAgent: meta.userAgent ?? null,
        createdAt: now,
        lastSeenAt: now,
        idleExpiresAt: new Date(now.getTime() + (await this.idleMs())),
        absoluteExpiresAt: new Date(now.getTime() + this.env.SESSION_ABSOLUTE_HOURS * 3_600_000),
      })
      .returning();
    return { token, session };
  }

  /** The live session for this token, extended for activity; null if missing/idle/expired/revoked. */
  async resolve(token: string): Promise<Session | null> {
    const now = this.clock.now();
    const [s] = await this.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.tokenHash, SessionService.hashToken(token)), isNull(sessions.revokedAt), gt(sessions.absoluteExpiresAt, now)))
      .limit(1);
    if (!s) return null;
    const idle = await this.idleMs();
    const sinceSeen = now.getTime() - s.lastSeenAt.getTime();
    if (sinceSeen >= idle) return null;
    if (sinceSeen >= TOUCH_EVERY_MS) {
      const idleExpiresAt = new Date(now.getTime() + idle);
      await this.db.update(sessions).set({ lastSeenAt: now, idleExpiresAt }).where(eq(sessions.id, s.id));
      return { ...s, lastSeenAt: now, idleExpiresAt };
    }
    return s;
  }

  /** A person's live sessions ("Where you're signed in"), most recently used first. */
  async listActive(subject: Subject): Promise<Session[]> {
    const now = this.clock.now();
    const idleCutoff = new Date(now.getTime() - (await this.idleMs()));
    return this.db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.subjectType, subject.type),
          eq(sessions.subjectId, subject.id),
          isNull(sessions.revokedAt),
          gt(sessions.absoluteExpiresAt, now),
          gt(sessions.lastSeenAt, idleCutoff),
        ),
      )
      .orderBy(desc(sessions.lastSeenAt), desc(sessions.createdAt));
  }

  /** A function telling when a session ended by itself (idle or absolute limit), or null while it is live. */
  async expiryChecker(): Promise<(s: Pick<Session, 'lastSeenAt' | 'absoluteExpiresAt'>) => Date | null> {
    const idle = await this.idleMs();
    const now = this.clock.now().getTime();
    return (s) => {
      const at = Math.min(s.lastSeenAt.getTime() + idle, s.absoluteExpiresAt.getTime());
      return at <= now ? new Date(at) : null;
    };
  }

  async revoke(id: string, reason: string): Promise<void> {
    await this.db.update(sessions).set({ revokedAt: this.clock.now(), revokedReason: reason }).where(and(eq(sessions.id, id), isNull(sessions.revokedAt)));
  }

  /** Ends one of this person's own sessions. False if it isn't theirs or has already ended. */
  async revokeOwn(subject: Subject, id: string, reason: string): Promise<boolean> {
    const rows = await this.db
      .update(sessions)
      .set({ revokedAt: this.clock.now(), revokedReason: reason })
      .where(and(eq(sessions.id, id), eq(sessions.subjectType, subject.type), eq(sessions.subjectId, subject.id), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });
    return rows.length > 0;
  }

  /** Revokes every open session of a person (optionally keeping one). Returns how many ended. */
  async revokeAllFor(subject: Subject, reason: string, exceptSessionId?: string): Promise<number> {
    const now = this.clock.now();
    const idleCutoff = new Date(now.getTime() - (await this.idleMs()));
    const rows = await this.db
      .update(sessions)
      .set({ revokedAt: now, revokedReason: reason })
      .where(and(eq(sessions.subjectType, subject.type), eq(sessions.subjectId, subject.id), isNull(sessions.revokedAt), exceptSessionId ? ne(sessions.id, exceptSessionId) : undefined))
      .returning({ id: sessions.id, lastSeenAt: sessions.lastSeenAt, absoluteExpiresAt: sessions.absoluteExpiresAt });
    // Count only sessions that were still live ("2 other devices signed out"), not long-idle ones.
    return rows.filter((r) => r.lastSeenAt > idleCutoff && r.absoluteExpiresAt > now).length;
  }
}
