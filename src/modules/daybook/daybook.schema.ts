import { check, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, isoDate, oneOf, paise, tstz, updatedAt } from '../../db/columns';
import { staff } from '../staff/staff.schema';

/**
 * Day end (PRD §5.27, §6.7; decision D12, docs/DECISIONS.md). Postings are dated by the India
 * calendar date. One row per date for the whole society: the cashier's cash count, then the super
 * admin's approval with a code, which closes (locks) that date. No row = nobody has counted yet.
 * Opening / in / out / expected are a snapshot taken at the count; approval checks they haven't moved.
 */
export const DAY_BOOK_STATUSES = ['open', 'counted', 'approved'] as const;
export type DayBookStatus = (typeof DAY_BOOK_STATUSES)[number];

export const dayBooks = pgTable(
  'day_books',
  {
    id: id(),
    businessDate: isoDate().notNull().unique(),
    status: text().$type<DayBookStatus>().notNull(),
    openingCashPaise: paise().notNull(),
    cashInPaise: paise().notNull(),
    cashOutPaise: paise().notNull(),
    expectedClosingPaise: paise().notNull(),
    countedCashPaise: paise(),
    /** counted − expected: below 0 the drawer is short, above 0 there is excess cash. */
    differencePaise: paise(),
    countNote: text(),
    countedByStaffId: uuid().references(() => staff.id),
    countedAt: tstz(),
    approvedByStaffId: uuid().references(() => staff.id),
    approvedAt: tstz(),
    approvalNote: text(),
    /** The last reopen (earlier ones are in the audit log). */
    reopenedByStaffId: uuid().references(() => staff.id),
    reopenedAt: tstz(),
    reopenReason: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('day_books_status_chk', oneOf(t.status, DAY_BOOK_STATUSES))],
);
