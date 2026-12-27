import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, isoDate, oneOf, paise, tstz } from '../../db/columns';
import { transactions } from '../cash/cash.schema';
import { staff } from '../staff/staff.schema';
import { loans } from './loans.schema';

/**
 * Changes to a running loan (upstream frontend Dec 2026: the loan's Part-payment and Top-up screens).
 * - **Part-payment:** extra principal, no charge; done at once (`status` = done), receipt in `txn_id`.
 * - **Top-up:** requested by staff (pending), approved by the super admin with a code (approved: payout voucher in
 *   `txn_id`) or withdrawn / replaced (cancelled). Nothing is blocked or paid while it is pending.
 * Either way the unpaid instalments from `next_n` on are replaced by a new schedule.
 */
export const LOAN_CHANGE_KINDS = ['part_payment', 'top_up'] as const;
export const LOAN_CHANGE_STATUSES = ['done', 'pending', 'approved', 'cancelled'] as const;
export type LoanChangeStatus = (typeof LOAN_CHANGE_STATUSES)[number];
export type PlannedBlock = { guarantorMemberId: string; accountId: string; amountPaise: number };

export const loanChanges = pgTable(
  'loan_changes',
  {
    id: id(),
    /** TOP-2026-0001 for top-ups; part-payments are known by their receipt. */
    ref: text().unique(),
    loanId: uuid()
      .notNull()
      .references(() => loans.id),
    kind: text().$type<(typeof LOAN_CHANGE_KINDS)[number]>().notNull(),
    status: text().$type<LoanChangeStatus>().notNull(),
    amountPaise: paise().notNull(),
    /** Part-payment: reduce_emi | reduce_tenure. */
    choice: text().$type<'reduce_emi' | 'reduce_tenure'>(),
    /** Top-up: new tenure for the whole new principal, EMI day, first EMI, what the money is for. */
    months: integer(),
    emiDay: integer(),
    firstDueDate: isoDate(),
    purpose: text(),
    feePaise: paise(),
    /** Number of the first instalment the new schedule replaces. */
    nextN: integer().notNull(),
    outstandingBeforePaise: paise().notNull(),
    emiBeforePaise: paise().notNull(),
    /** Top-up: the guarantors' extra blocks, planned at request time and taken on approval. */
    blocks: jsonb().$type<PlannedBlock[]>(),
    txnId: uuid().references(() => transactions.id),
    requestedByStaffId: uuid()
      .notNull()
      .references(() => staff.id),
    requestedAt: tstz().notNull(),
    decidedByStaffId: uuid().references(() => staff.id),
    decidedAt: tstz(),
    createdAt: createdAt(),
  },
  (t) => [
    check('loan_changes_kind_chk', oneOf(t.kind, LOAN_CHANGE_KINDS)),
    check('loan_changes_status_chk', oneOf(t.status, LOAN_CHANGE_STATUSES)),
    check('loan_changes_amount_chk', sql`${t.amountPaise} > 0`),
    index('loan_changes_loan_idx').on(t.loanId),
  ],
);
