import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, oneOf, tstz } from '../../db/columns';
import { staff } from '../staff/staff.schema';

/**
 * Notifications (PRD §5.36, §7; backend plan §8, decision DEC-06 in docs/DECISIONS.md).
 *
 * outbox_events: written by the module that made the change, **in the same database transaction**
 * (so a rolled-back change never notifies, and a committed one always does). The worker turns each
 * event into notifications: one in-app row per recipient, plus an email row when the person's
 * preferences say so. Email rows are sent by the worker queue and keep their delivery status.
 */
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: id(),
    type: text().notNull(), // limit.requested, withdrawal.held, daybook.counted…
    payload: jsonb().notNull(),
    /** Same key twice = one event (daily scans run again after a restart). */
    dedupeKey: text().unique(),
    createdAt: createdAt(),
    dispatchedAt: tstz(),
    attempts: integer().notNull().default(0),
    lastError: text(),
  },
  (t) => [index('outbox_pending_idx').on(t.createdAt).where(sql`${t.dispatchedAt} is null`)],
);

export const NOTIFICATION_CHANNELS = ['in_app', 'email'] as const;
export const NOTIFICATION_STATUSES = ['delivered', 'queued', 'sent', 'failed'] as const;
export const NOTIFICATION_CATEGORIES = ['approvals', 'loans', 'limits', 'daybook', 'help', 'system'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    staffId: uuid()
      .notNull()
      .references(() => staff.id, { onDelete: 'cascade' }),
    channel: text().$type<(typeof NOTIFICATION_CHANNELS)[number]>().notNull(),
    eventType: text().notNull(),
    category: text().$type<NotificationCategory>().notNull(),
    title: text().notNull(),
    body: text().notNull().default(''),
    /** Screen to open (frontend route). */
    link: text(),
    /** Inline actions on the bell item (extra-limit request: approve / decline). */
    actions: jsonb(),
    /** in_app: delivered · email: queued → sent | failed (after retries). */
    status: text().$type<(typeof NOTIFICATION_STATUSES)[number]>().notNull(),
    attempts: integer().notNull().default(0),
    error: text(),
    outboxId: uuid().references(() => outboxEvents.id),
    createdAt: createdAt(),
    sentAt: tstz(),
    readAt: tstz(),
  },
  (t) => [
    check('notifications_channel_chk', oneOf(t.channel, NOTIFICATION_CHANNELS)),
    check('notifications_status_chk', oneOf(t.status, NOTIFICATION_STATUSES)),
    check('notifications_category_chk', oneOf(t.category, NOTIFICATION_CATEGORIES)),
    index('notifications_bell_idx').on(t.staffId, t.channel, t.createdAt),
    index('notifications_email_queue_idx').on(t.status).where(sql`${t.channel} = 'email' and ${t.status} = 'queued'`),
  ],
);

/**
 * Scheduled jobs that already ran (one row per job and day): the worker's minute tick runs a job
 * once its time has passed and it has no row yet, so a worker that was down catches up on restart.
 */
export const jobRuns = pgTable(
  'job_runs',
  {
    name: text().notNull(), // overdue-scan, daily-summary, cash-summary
    runKey: text().notNull(), // 2026-11-12
    ranAt: tstz().notNull().defaultNow(),
    result: jsonb(),
  },
  (t) => [primaryKey({ columns: [t.name, t.runKey] })],
);
