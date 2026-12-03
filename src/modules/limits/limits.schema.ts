import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { id, isoDate, oneOf, paise, tstz, updatedAt } from '../../db/columns';
import { staff } from '../staff/staff.schema';

/**
 * Daily work limits (backend plan M11; PRD §5.32, §6.6). One row per staff member per business day:
 * what was topped up and what their counted cash entries used. Row-locked while posting cash, so two
 * entries at once can't go over. A new day has no row: the limit "resets" by itself.
 */
export const staffDailyLimits = pgTable(
  'staff_daily_limits',
  {
    id: id(),
    staffId: uuid()
      .notNull()
      .references(() => staff.id),
    businessDate: isoDate().notNull(),
    limitPaise: paise().notNull().default(0),
    usedPaise: paise().notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('staff_daily_limits_staff_date_uq').on(t.staffId, t.businessDate),
    index('staff_daily_limits_date_idx').on(t.businessDate),
    check('staff_daily_limits_amounts_chk', sql`${t.limitPaise} >= 0 and ${t.usedPaise} >= 0`),
  ],
);

export const TOPUP_SOURCES = ['manual', 'copy_yesterday', 'request'] as const;

/** Every top-up: who gave how much to whom, why, and whether an approval code was checked. */
export const limitTopUps = pgTable(
  'limit_topups',
  {
    id: id(),
    staffId: uuid()
      .notNull()
      .references(() => staff.id),
    businessDate: isoDate().notNull(),
    amountPaise: paise().notNull(),
    reason: text().notNull(),
    source: text().$type<(typeof TOPUP_SOURCES)[number]>().notNull(),
    requestId: uuid().references(() => limitRequests.id),
    byStaffId: uuid()
      .notNull()
      .references(() => staff.id),
    otpVerified: boolean().notNull(),
    createdAt: tstz().notNull(),
  },
  (t) => [
    index('limit_topups_date_idx').on(t.businessDate),
    index('limit_topups_staff_idx').on(t.staffId, t.businessDate),
    check('limit_topups_amount_chk', sql`${t.amountPaise} > 0`),
    check('limit_topups_source_chk', oneOf(t.source, TOPUP_SOURCES)),
  ],
);

export const REQUEST_STATUSES = ['pending', 'approved', 'declined'] as const;

/** "Request more limit" from a staff member (PRD §5.32 Extra limit requests). One pending per person per day. */
export const limitRequests = pgTable(
  'limit_requests',
  {
    id: id(),
    staffId: uuid()
      .notNull()
      .references(() => staff.id),
    businessDate: isoDate().notNull(),
    amountPaise: paise().notNull(),
    message: text().notNull(),
    status: text().$type<(typeof REQUEST_STATUSES)[number]>().notNull().default('pending'),
    decidedByStaffId: uuid().references(() => staff.id),
    decidedAt: tstz(),
    decisionNote: text(),
    createdAt: tstz().notNull(),
  },
  (t) => [
    index('limit_requests_date_idx').on(t.businessDate),
    uniqueIndex('limit_requests_one_pending_uq').on(t.staffId, t.businessDate).where(sql`${t.status} = 'pending'`),
    check('limit_requests_amount_chk', sql`${t.amountPaise} > 0`),
    check('limit_requests_status_chk', oneOf(t.status, REQUEST_STATUSES)),
  ],
);
