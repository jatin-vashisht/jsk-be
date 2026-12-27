import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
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
export const TXN_TYPES = ['deposit', 'withdrawal', 'emi', 'part_payment', 'disbursal', 'share', 'fee', 'interest', 'transfer', 'closure_payout', 'reversal'] as const;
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
    receiptNo: text(), // RCPT-2026-27-000123 / PAY-… / REV-… (demo data: RCP-261112-019). Several entries share one only when posted together (fees)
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
    /** Large withdrawals (above the society threshold): who countersigned, and when the money moved. */
    countersignedByStaffId: uuid().references(() => staff.id),
    countersignedAt: tstz(),
    /** Why it was declined ("Declined: …") or reversed (the reason given). */
    statusReason: text(),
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
    index('txn_receipt_idx').on(t.receiptNo),
    index('txn_status_idx').on(t.status),
    index('txn_reversal_of_idx').on(t.reversalOfTxnId),
  ],
);

/** How an EMI receipt was split across instalments (late fee → interest → principal). */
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
    lateFeePaise: paise().notNull().default(0),
  },
  (t) => [index('loan_allocations_loan_idx').on(t.loanId), index('loan_allocations_txn_idx').on(t.txnId)],
);

// ── Ledger (backend plan §5 "Cash", §6.1) ────────────────────────────────────────────────────

/** Chart of accounts (seeded from GL_HEADS in ledger-rules.ts). */
export const glHeads = pgTable(
  'gl_heads',
  {
    code: text().primaryKey(), // CASH, BANK, SB, CD, RD, FD, SHARE, LOANS, INT_INCOME…
    name: text().notNull(),
    type: text().$type<'asset' | 'liability' | 'equity' | 'income' | 'expense'>().notNull(),
    sortOrder: integer().notNull().default(0),
  },
  (t) => [check('gl_heads_type_chk', oneOf(t.type, ['asset', 'liability', 'equity', 'income', 'expense']))],
);

/** One journal entry per transaction. Its lines must balance (deferred trigger, migration 0005). */
export const journalEntries = pgTable(
  'journal_entries',
  {
    id: id(),
    txnId: uuid()
      .notNull()
      .unique()
      .references(() => transactions.id),
    businessDate: isoDate().notNull(),
    narration: text().notNull(),
    postedAt: tstz().notNull().defaultNow(),
  },
  (t) => [index('journal_entries_date_idx').on(t.businessDate)],
);

/** Debit or credit to one ledger head, optionally against a member account or loan (the sub-ledger). */
export const journalLines = pgTable(
  'journal_lines',
  {
    id: id(),
    entryId: uuid()
      .notNull()
      .references(() => journalEntries.id),
    glCode: text()
      .notNull()
      .references(() => glHeads.code),
    accountId: uuid().references(() => accounts.id),
    loanId: uuid().references(() => loans.id),
    debitPaise: paise().notNull().default(0),
    creditPaise: paise().notNull().default(0),
  },
  (t) => [
    check('journal_lines_one_side_chk', sql`(${t.debitPaise} > 0 and ${t.creditPaise} = 0) or (${t.creditPaise} > 0 and ${t.debitPaise} = 0)`),
    index('journal_lines_entry_idx').on(t.entryId),
    index('journal_lines_account_idx').on(t.accountId),
    index('journal_lines_gl_idx').on(t.glCode),
  ],
);

/** Receipt counters per series (RCPT money in, PAY money out, REV reversals) and financial year. */
export const receiptSequences = pgTable(
  'receipt_sequences',
  {
    series: text().notNull(),
    fiscalYear: text().notNull(),
    nextValue: integer().notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.series, t.fiscalYear] })],
);
