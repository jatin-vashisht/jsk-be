import { boolean, check, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, oneOf, tstz } from '../../db/columns';
import { staff } from '../staff/staff.schema';

/**
 * Every report generated for download (PRD §5.26 "Last run", §11 "exports are logged"; DEC-12).
 * The CSV itself is a file (purpose report_export, owner = this run) in FileStorage: S3 `exports/`.
 */
export const reportRuns = pgTable(
  'report_runs',
  {
    id: id(),
    code: text().notNull(), // trial-balance, overdue-npa…
    params: jsonb().notNull(),
    status: text().$type<'done' | 'failed'>().notNull(),
    rowCount: integer().notNull().default(0),
    fileId: uuid(),
    fileName: text(),
    error: text(),
    requestedByStaffId: uuid().references(() => staff.id),
    createdAt: createdAt(),
    finishedAt: tstz(),
  },
  (t) => [check('report_runs_status_chk', oneOf(t.status, ['done', 'failed'])), index('report_runs_code_idx').on(t.code, t.createdAt)],
);

/**
 * Scheduled reports (DEC-26): run daily, weekly or monthly at an India time, as the person who scheduled it; the
 * recipients (staff who can see reports) are told in the app and by email with a link to Reports → Export history.
 */
export const reportSchedules = pgTable(
  'report_schedules',
  {
    id: id(),
    code: text().notNull(),
    params: jsonb().notNull().default({}),
    frequency: text().$type<'daily' | 'weekly' | 'monthly'>().notNull(),
    at: text().notNull(), // HH:MM, India time
    dayOfWeek: integer(), // weekly: 1 = Monday … 7 = Sunday
    dayOfMonth: integer(), // monthly: 1–28
    recipientStaffIds: jsonb().$type<string[]>().notNull().default([]),
    active: boolean().notNull().default(true),
    nextRunAt: tstz().notNull(),
    lastRunAt: tstz(),
    lastRunId: uuid(),
    lastError: text(),
    createdByStaffId: uuid()
      .notNull()
      .references(() => staff.id),
    createdAt: createdAt(),
  },
  (t) => [
    check('report_schedules_frequency_chk', oneOf(t.frequency, ['daily', 'weekly', 'monthly'])),
    index('report_schedules_due_idx').on(t.active, t.nextRunAt),
  ],
);

