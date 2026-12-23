import { check, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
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
