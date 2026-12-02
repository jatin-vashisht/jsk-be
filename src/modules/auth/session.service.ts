import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import { Clock } from '../../common/clock';
import { ENV, type Env } from '../../config/env';
import { DB, type Db } from '../../db/db.module';
import { sessions, type SubjectType } from './auth.schema';

type Session = typeof sessions.$inferSelect;

/** Only write `last_seen_at` again after this long, so busy screens don't write on every request. */
const TOUCH_EVERY_MS = 60_000;

/**
 * Server-side sessions: the browser holds a random 256-bit token in an HttpOnly cookie; the DB
 * stores only its SHA-256. Idle timeout slides with activity; the absolute limit never moves.
 */
@Injectable()
export class SessionService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    @Inject(Clock) private readonly clock: Clock,
  ) {}

  static hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private idleUntil(from: Date): Date {
    return new Date(from.getTime() + this.env.SESSION_IDLE_MINUTES * 60_000);
  }

  async create(subject: { type: SubjectType; id: string }, meta: { ip?: string | null; userAgent?: string | null }) {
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
        idleExpiresAt: this.idleUntil(now),
        absoluteExpiresAt: new Date(now.getTime() + this.env.SESSION_ABSOLUTE_HOURS * 3_600_000),
      })
      .returning();
    return { token, session };
  }

  /** The live session for this token, extended for activity; null if missing/expired/revoked. */
  async resolve(token: string): Promise<Session | null> {
    const now = this.clock.now();
    const [s] = await this.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.tokenHash, SessionService.hashToken(token)), isNull(sessions.revokedAt), gt(sessions.idleExpiresAt, now), gt(sessions.absoluteExpiresAt, now)))
      .limit(1);
    if (!s) return null;
    if (now.getTime() - s.lastSeenAt.getTime() >= TOUCH_EVERY_MS) {
      const idle = this.idleUntil(now);
      await this.db.update(sessions).set({ lastSeenAt: now, idleExpiresAt: idle }).where(eq(sessions.id, s.id));
      return { ...s, lastSeenAt: now, idleExpiresAt: idle };
    }
    return s;
  }

  async revoke(id: string, reason: string): Promise<void> {
    await this.db.update(sessions).set({ revokedAt: this.clock.now(), revokedReason: reason }).where(and(eq(sessions.id, id), isNull(sessions.revokedAt)));
  }

  /** Revokes every open session of a person (optionally keeping one). Returns how many ended. */
  async revokeAllFor(subject: { type: SubjectType; id: string }, reason: string, exceptSessionId?: string): Promise<number> {
    const rows = await this.db
      .update(sessions)
      .set({ revokedAt: this.clock.now(), revokedReason: reason })
      .where(and(eq(sessions.subjectType, subject.type), eq(sessions.subjectId, subject.id), isNull(sessions.revokedAt), exceptSessionId ? ne(sessions.id, exceptSessionId) : undefined))
      .returning({ id: sessions.id });
    return rows.length;
  }
}
