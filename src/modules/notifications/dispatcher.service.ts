import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { Clock } from '../../common/clock';
import { ENV, type Env } from '../../config/env';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { Mailer } from '../../infra/mail/mailer';
import { NOTIFICATION_EVENTS, type ChannelChoice } from '../staff/notification-events';
import { staffNotificationPreferences } from '../staff/staff.schema';
import { audienceOf, emailFor, messageFor, type Audience, type Message, type OutboxEvent, type PrefEvent } from './notification-rules';
import { notifications, outboxEvents } from './notifications.schema';
import { SummaryService } from './summary.service';

type Person = { id: string; email: string | null };
/** One delivery: who, what, through which channels. */
export type Delivery = { staffId: string; email: string | null; message: Message; channels: ChannelChoice };

export const MAIL_MAX_ATTEMPTS = 5;

/**
 * Turns outbox events into notifications (worker side of DEC-06). Each event: work out the message
 * and the audience, apply each person's preferences, write one in-app row and/or one queued email row
 * per person, mark the event dispatched — all in one transaction, one savepoint per event so a bad
 * event doesn't stop the others. Rows are locked with SKIP LOCKED, so two workers never double-send.
 */
@Injectable()
export class OutboxDispatcher {
  private readonly logger = new Logger('Notifications');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(SummaryService) private readonly summaries: SummaryService,
  ) {}

  /** Active staff who hold `permission` (role default or a personal grant, minus a personal revoke). */
  async holders(tx: DbOrTx, a: Exclude<Audience, { staffIds: string[] }>): Promise<Person[]> {
    const { rows } = await tx.execute<Person>(sql`
      select s.id, s.email from staff s
      where s.status = 'active'
        and (
          (exists (select 1 from role_permissions rp where rp.role_code = s.role_code and rp.permission_key = ${a.permission})
             and not exists (select 1 from staff_permission_overrides o where o.staff_id = s.id and o.permission_key = ${a.permission} and o.effect = 'revoke'))
          or exists (select 1 from staff_permission_overrides o where o.staff_id = s.id and o.permission_key = ${a.permission} and o.effect = 'grant')
          or ${a.also?.role ?? null}::text = s.role_code
        )
      order by s.staff_no`);
    const except = new Set(a.except ?? []);
    return rows.filter((r) => !except.has(r.id));
  }

  private async people(tx: DbOrTx, a: Audience): Promise<Person[]> {
    if ('staffIds' in a) {
      if (!a.staffIds.length) return [];
      const { rows } = await tx.execute<Person>(sql`select id, email from staff where status = 'active' and id in (${sql.join(
        a.staffIds.map((i) => sql`${i}`),
        sql`, `,
      )})`);
      return rows;
    }
    return this.holders(tx, a);
  }

  /** Each person's channels for a preference event (no row = the default from Settings). */
  async channels(tx: DbOrTx, staffIds: string[], pref: PrefEvent | null): Promise<Map<string, ChannelChoice>> {
    const out = new Map<string, ChannelChoice>();
    if (!pref) {
      staffIds.forEach((id) => out.set(id, { inApp: true, email: false, sms: false }));
      return out;
    }
    const defaults = NOTIFICATION_EVENTS.find((e) => e.code === pref)!.defaults;
    staffIds.forEach((id) => out.set(id, { ...defaults }));
    if (staffIds.length) {
      const rows = await tx
        .select()
        .from(staffNotificationPreferences)
        .where(and(inArray(staffNotificationPreferences.staffId, staffIds), eq(staffNotificationPreferences.eventCode, pref)));
      rows.forEach((r) => out.set(r.staffId, { inApp: r.inApp, email: r.email, sms: r.sms }));
    }
    return out;
  }

  private async deliveries(tx: DbOrTx, e: OutboxEvent): Promise<Delivery[]> {
    if (e.type === 'summary.daily' || e.type === 'cash.summary') return this.summaries.deliveries(tx, e);
    const message = messageFor(e);
    const people = await this.people(tx, audienceOf(e));
    const channels = await this.channels(
      tx,
      people.map((p) => p.id),
      message.pref,
    );
    return people.map((p) => ({ staffId: p.id, email: p.email, message, channels: channels.get(p.id)! }));
  }

  /** Dispatches up to `limit` pending events. Returns the ids of the emails to send. */
  async runOnce(limit = 50): Promise<{ events: number; emails: string[] }> {
    return this.db.transaction(async (tx) => {
      const pending = await tx.select().from(outboxEvents).where(isNull(outboxEvents.dispatchedAt)).orderBy(asc(outboxEvents.createdAt)).limit(limit).for('update', { skipLocked: true });
      const emails: string[] = [];
      for (const ev of pending) {
        try {
          await tx.transaction(async (sp) => {
            const list = await this.deliveries(sp, ev.payload as OutboxEvent);
            const now = this.clock.now();
            const rows = list.flatMap((d) => {
              const base = { staffId: d.staffId, eventType: ev.type, category: d.message.category, title: d.message.title, body: d.message.body, link: d.message.link, outboxId: ev.id, createdAt: now };
              const out: (typeof notifications.$inferInsert)[] = [];
              if (d.channels.inApp) out.push({ ...base, channel: 'in_app', status: 'delivered', actions: d.message.actions });
              if (d.channels.email && d.email) out.push({ ...base, channel: 'email', status: 'queued' });
              return out;
            });
            if (rows.length) {
              const inserted = await sp.insert(notifications).values(rows).returning({ id: notifications.id, channel: notifications.channel });
              emails.push(...inserted.filter((r) => r.channel === 'email').map((r) => r.id));
            }
            await sp.update(outboxEvents).set({ dispatchedAt: now, attempts: sql`${outboxEvents.attempts} + 1` }).where(eq(outboxEvents.id, ev.id));
          });
        } catch (err) {
          this.logger.warn(`Outbox event ${ev.type} (${ev.id}) failed: ${(err as Error).message}`);
          await tx.update(outboxEvents).set({ attempts: sql`${outboxEvents.attempts} + 1`, lastError: (err as Error).message.slice(0, 500) }).where(eq(outboxEvents.id, ev.id));
        }
      }
      return { events: pending.length, emails };
    });
  }
}

/**
 * Sends one queued email notification and records the result. Throws on failure so the queue
 * retries it (with backoff); after MAIL_MAX_ATTEMPTS it is marked failed and kept for the record.
 */
@Injectable()
export class MailDelivery {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(Mailer) private readonly mailer: Mailer,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async send(id: string): Promise<'sent' | 'skipped'> {
    const [n] = await this.db.select().from(notifications).where(and(eq(notifications.id, id), eq(notifications.channel, 'email')));
    if (!n || n.status !== 'queued') return 'skipped';
    // Sent to the address the person has now (they may have changed it since the event).
    const { rows } = await this.db.execute<{ email: string }>(sql`select email from staff where id = ${n.staffId}`);
    const to = rows[0].email;
    const { subject, text } = emailFor(n, this.env.APP_URL);
    try {
      await this.mailer.send({ to, subject, text });
      await this.db
        .update(notifications)
        .set({ status: 'sent', sentAt: this.clock.now(), attempts: n.attempts + 1, error: null })
        .where(eq(notifications.id, id));
      return 'sent';
    } catch (err) {
      const attempts = n.attempts + 1;
      await this.db
        .update(notifications)
        .set({ attempts, error: (err as Error).message.slice(0, 500), status: attempts >= MAIL_MAX_ATTEMPTS ? 'failed' : 'queued' })
        .where(eq(notifications.id, id));
      throw err;
    }
  }

  /** Emails still queued after `olderThanMs` (their queue job was lost): to queue again. */
  async stale(olderThanMs = 120_000): Promise<string[]> {
    const before = new Date(this.clock.now().getTime() - olderThanMs);
    const rows = await this.db
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.channel, 'email'), eq(notifications.status, 'queued'), lt(notifications.createdAt, before)))
      .limit(200);
    return rows.map((r) => r.id);
  }
}
