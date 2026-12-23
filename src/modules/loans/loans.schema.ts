import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, isoDate, oneOf, paise, tstz, updatedAt } from '../../db/columns';
import { accounts } from '../accounts/accounts.schema';
import { members } from '../members/members.schema';
import { branches, loanSchemes } from '../settings/settings.schema';
import { staff } from '../staff/staff.schema';

/**
 * Loans, instalment schedule, guarantors, guarantor notices and liens (backend plan M8; module 10).
 * Document uploads and recovery visits arrive later.
 */
export const LOAN_STATUSES = ['draft', 'block_pending', 'pending_approval', 'rejected', 'ready_to_issue', 'active', 'closed', 'foreclosed', 'written_off'] as const;
export type LoanStatus = (typeof LOAN_STATUSES)[number];

export const loans = pgTable(
  'loans',
  {
    id: id(),
    loanNo: text().notNull().unique(), // LN-2026-0149
    memberId: uuid()
      .notNull()
      .references(() => members.id),
    schemeId: uuid()
      .notNull()
      .references(() => loanSchemes.id),
    purpose: text().notNull(),
    principalPaise: paise().notNull(),
    rateBp: integer().notNull(), // locked when the loan is created
    tenureMonths: integer().notNull(),
    emiPaise: paise().notNull(),
    status: text().$type<LoanStatus>().notNull().default('draft'),
    appliedOn: isoDate().notNull(),
    approvedOn: isoDate(),
    issuedOn: isoDate(),
    closedOn: isoDate(),
    principalOutstandingPaise: paise().notNull().default(0), // cache, changed only by the PostingService
    emiDay: integer().notNull().default(5), // 5th / 10th / 15th of the month
    createdByStaffId: uuid().references(() => staff.id),
    approvedByStaffId: uuid().references(() => staff.id),
    issuedByStaffId: uuid().references(() => staff.id),
    decisionReason: text(), // why it was rejected
    payoutMode: text().$type<'savings' | 'neft' | 'cash'>(),
    feePaise: paise().notNull().default(0), // processing fee taken out of the loan at issue
    sharesPaise: paise().notNull().default(0), // share top-up bought out of the loan at issue
    netPaidPaise: paise().notNull().default(0),
    branchId: uuid()
      .notNull()
      .references(() => branches.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('loans_status_chk', oneOf(t.status, LOAN_STATUSES)),
    check('loans_amounts_chk', sql`${t.principalPaise} > 0 and ${t.principalOutstandingPaise} >= 0 and ${t.principalOutstandingPaise} <= ${t.principalPaise}`),
    index('loans_member_idx').on(t.memberId),
    index('loans_status_idx').on(t.status),
  ],
);

export const loanInstallments = pgTable(
  'loan_installments',
  {
    id: id(),
    loanId: uuid()
      .notNull()
      .references(() => loans.id, { onDelete: 'cascade' }),
    n: integer().notNull(),
    dueDate: isoDate().notNull(),
    emiPaise: paise().notNull(),
    principalPaise: paise().notNull(),
    interestPaise: paise().notNull(),
    paidPaise: paise().notNull().default(0),
    paidOn: isoDate(), // date it became fully paid
  },
  (t) => [
    unique('loan_installments_loan_n_uq').on(t.loanId, t.n),
    index('loan_installments_due_idx').on(t.dueDate),
    check('loan_installments_paid_chk', sql`${t.paidPaise} >= 0 and ${t.paidPaise} <= ${t.emiPaise}`),
  ],
);

export const GUARANTOR_STATUSES = ['proposed', 'blocked', 'released', 'replaced'] as const;

export const loanGuarantors = pgTable(
  'loan_guarantors',
  {
    id: id(),
    loanId: uuid()
      .notNull()
      .references(() => loans.id, { onDelete: 'cascade' }),
    guarantorMemberId: uuid()
      .notNull()
      .references(() => members.id),
    requiredBlockPaise: paise().notNull(),
    status: text().$type<(typeof GUARANTOR_STATUSES)[number]>().notNull().default('proposed'),
    createdAt: createdAt(),
  },
  (t) => [
    check('loan_guarantors_status_chk', oneOf(t.status, GUARANTOR_STATUSES)),
    unique('loan_guarantors_uq').on(t.loanId, t.guarantorMemberId),
    index('loan_guarantors_member_idx').on(t.guarantorMemberId),
  ],
);

export const guarantorNotices = pgTable(
  'guarantor_notices',
  {
    id: id(),
    loanId: uuid()
      .notNull()
      .references(() => loans.id, { onDelete: 'cascade' }),
    guarantorMemberId: uuid()
      .notNull()
      .references(() => members.id),
    channel: text().$type<'sms' | 'letter' | 'email'>().notNull(),
    sentAt: tstz().notNull().defaultNow(),
  },
  (t) => [index('guarantor_notices_loan_idx').on(t.loanId, t.guarantorMemberId)],
);

export const LIEN_STATUSES = ['active', 'released'] as const;

/**
 * Guarantor funds blocked against a loan (PRD §5.14): one row per account. `accounts.blocked_paise`
 * is the sum of an account's active liens, changed together with them. Released when the loan closes
 * or is rejected.
 */
export const accountLiens = pgTable(
  'account_liens',
  {
    id: id(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id),
    loanId: uuid()
      .notNull()
      .references(() => loans.id),
    guarantorMemberId: uuid()
      .notNull()
      .references(() => members.id),
    amountPaise: paise().notNull(),
    status: text().$type<(typeof LIEN_STATUSES)[number]>().notNull().default('active'),
    createdByStaffId: uuid().references(() => staff.id),
    createdAt: createdAt(),
    releasedAt: tstz(),
  },
  (t) => [
    check('account_liens_amount_chk', sql`${t.amountPaise} > 0`),
    check('account_liens_status_chk', oneOf(t.status, LIEN_STATUSES)),
    index('account_liens_loan_idx').on(t.loanId),
    index('account_liens_account_idx').on(t.accountId),
  ],
);

/**
 * Loans already announced as N+ days overdue (module 12 daily scan), one row per loan and the
 * oldest unpaid due date it was announced for: a loan is announced once per time it falls behind.
 */
export const loanOverdueAlerts = pgTable(
  'loan_overdue_alerts',
  {
    loanId: uuid()
      .notNull()
      .references(() => loans.id, { onDelete: 'cascade' }),
    oldestDueDate: isoDate().notNull(),
    alertedAt: tstz().notNull().defaultNow(),
  },
  (t) => [unique('loan_overdue_alerts_uq').on(t.loanId, t.oldestDueDate)],
);
