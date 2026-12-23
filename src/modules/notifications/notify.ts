import { Global, Injectable, Module } from '@nestjs/common';
import type { DbOrTx } from '../../db/db.module';
import type { OutboxEvent } from './notification-rules';
import { outboxEvents } from './notifications.schema';

/**
 * How any module says "this happened, tell the right people": an outbox row written **inside the
 * caller's own database transaction** (DEC-06). The worker delivers it later (in-app + email per
 * preferences), so a slow mail server never slows a posting, and a rolled-back change never notifies.
 * Global, so modules don't import the Notifications module (and no import cycles).
 */
@Injectable()
export class Notify {
  /** `dedupeKey`: the same key twice is stored once (daily scans, retried requests). */
  async emit(tx: DbOrTx, event: OutboxEvent, dedupeKey?: string): Promise<void> {
    await tx
      .insert(outboxEvents)
      .values({ type: event.type, payload: event, dedupeKey: dedupeKey ?? null })
      .onConflictDoNothing({ target: outboxEvents.dedupeKey });
  }
}

@Global()
@Module({ providers: [Notify], exports: [Notify] })
export class NotifyModule {}
