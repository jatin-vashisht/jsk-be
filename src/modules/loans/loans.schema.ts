import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, isoDate, oneOf, paise, tstz, updatedAt } from '../../db/columns';
import { members } from '../members/members.schema';
import { branches, loanSchemes } from '../settings/settings.schema';

/**
 * Loans, instalment schedule, guarantors and guarantor notices (backend plan M8). Eligibility,
 * documents, liens (fund blocking), penalties and recovery visits arrive with the Loans module.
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
