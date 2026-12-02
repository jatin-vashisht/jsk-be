import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, isoDate, oneOf, paise, tstz } from '../../db/columns';
import { accounts } from '../accounts/accounts.schema';
import { loans } from '../loans/loans.schema';
import { members } from '../members/members.schema';
import { branches } from '../settings/settings.schema';
import { staff } from '../staff/staff.schema';

/**
 * Every money movement (backend plan M9). Rows are never updated or deleted by business code:
 * a reversal is a new row pointing at the original. Written only by the PostingService
 * (Cash module); the ledger (journal lines) arrives with that module.
 */
export const TXN_TYPES = ['deposit', 'withdrawal', 'emi', 'disbursal', 'share', 'fee', 'interest', 'transfer', 'closure_payout', 'reversal'] as const;
export type TxnType = (typeof TXN_TYPES)[number];
export const TXN_MODES = ['cash', 'upi', 'cheque', 'neft', 'transfer', 'auto_debit', 'system'] as const;
export type TxnMode = (typeof TXN_MODES)[number];
export const TXN_STATUSES = ['completed', 'pending_clearance', 'pending_countersign', 'failed', 'reversed'] as const;
export type TxnStatus = (typeof TXN_STATUSES)[number];

export const transactions = pgTable(
  'transactions',
  {
    id: id(),
    txnNo: text().notNull().unique(), // TXN-80412
    receiptNo: text(), // RCP-1112-019 / PAY-1112-003
    businessDate: isoDate().notNull(),
    postedAt: tstz().notNull().defaultNow(),
    type: text().$type<TxnType>().notNull(),
    mode: text().$type<TxnMode>().notNull(),
    amountPaise: paise().notNull(),
    direction: text().$type<'in' | 'out'>().notNull(),
    memberId: uuid().references(() => members.id),
    accountId: uuid().references(() => accounts.id),
    loanId: uuid().references(() => loans.id),
    reference: text(), // UPI ref, cheque no.
    remarks: text(),
    status: text().$type<TxnStatus>().notNull().default('completed'),
    postedByStaffId: uuid().references(() => staff.id),
    branchId: uuid()
      .notNull()
      .references(() => branches.id),
    reversalOfTxnId: uuid(),
    idempotencyKey: text().unique(),
    createdAt: createdAt(),
  },
  (t) => [
    check('txn_type_chk', oneOf(t.type, TXN_TYPES)),
    check('txn_mode_chk', oneOf(t.mode, TXN_MODES)),
    check('txn_status_chk', oneOf(t.status, TXN_STATUSES)),
    check('txn_direction_chk', oneOf(t.direction, ['in', 'out'])),
    check('txn_amount_chk', sql`${t.amountPaise} > 0`),
    index('txn_business_date_idx').on(t.businessDate),
    index('txn_member_idx').on(t.memberId),
    index('txn_loan_idx').on(t.loanId),
    index('txn_account_idx').on(t.accountId),
    index('txn_staff_date_idx').on(t.postedByStaffId, t.businessDate),
  ],
);

/** How an EMI receipt was split across instalments (penal → interest → principal, ⚖ confirm order). */
export const loanAllocations = pgTable(
  'loan_allocations',
  {
    id: id(),
    txnId: uuid()
      .notNull()
      .references(() => transactions.id),
    loanId: uuid()
      .notNull()
      .references(() => loans.id),
    installmentN: integer().notNull(),
    principalPaise: paise().notNull().default(0),
    interestPaise: paise().notNull().default(0),
    penalPaise: paise().notNull().default(0),
  },
  (t) => [index('loan_allocations_loan_idx').on(t.loanId), index('loan_allocations_txn_idx').on(t.txnId)],
);
