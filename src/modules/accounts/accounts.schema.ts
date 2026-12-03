import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, isoDate, oneOf, paise, updatedAt } from '../../db/columns';
import { members } from '../members/members.schema';
import { branches, depositSchemes } from '../settings/settings.schema';

/**
 * Deposit accounts (backend plan M7): savings (SB), compulsory deposit (CD), RD, FD, share capital.
 * `balancePaise` / `blockedPaise` are caches that only the PostingService may change.
 * Liens (guarantor blocks) and standing instructions arrive with the Loans and Jobs modules.
 */
export const ACCOUNT_PRODUCTS = ['SB', 'CD', 'RD', 'FD', 'SHARE'] as const;
export type AccountProduct = (typeof ACCOUNT_PRODUCTS)[number];
export const ACCOUNT_STATUSES = ['active', 'closure_requested', 'matured', 'closed'] as const;

export const accounts = pgTable(
  'accounts',
  {
    id: id(),
    accountNo: text().notNull().unique(), // SB-0412, RD-0412-01
    memberId: uuid()
      .notNull()
      .references(() => members.id),
    product: text().$type<AccountProduct>().notNull(),
    schemeId: uuid().references(() => depositSchemes.id), // SB/RD/FD: the scheme whose rate was copied at opening
    rateBp: integer().notNull().default(0), // locked at opening
    status: text().$type<(typeof ACCOUNT_STATUSES)[number]>().notNull().default('active'),
    openedOn: isoDate().notNull(),
    closedOn: isoDate(),
    branchId: uuid()
      .notNull()
      .references(() => branches.id),
    balancePaise: paise().notNull().default(0),
    blockedPaise: paise().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('accounts_product_chk', oneOf(t.product, ACCOUNT_PRODUCTS)),
    check('accounts_status_chk', oneOf(t.status, ACCOUNT_STATUSES)),
    check('accounts_balance_chk', sql`${t.balancePaise} >= 0 and ${t.blockedPaise} >= 0 and ${t.blockedPaise} <= ${t.balancePaise}`),
    index('accounts_member_idx').on(t.memberId),
  ],
);

/** Recurring deposit terms: a fixed monthly instalment for a number of months. */
export const accountRdTerms = pgTable(
  'account_rd_terms',
  {
    accountId: uuid()
      .primaryKey()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    instalmentPaise: paise().notNull(),
    tenureMonths: integer().notNull(),
    instalmentDay: integer().notNull(), // day of the month the instalment is due (1–28)
    maturityDate: isoDate().notNull(),
  },
  (t) => [check('rd_terms_chk', sql`${t.instalmentPaise} > 0 and ${t.tenureMonths} between 12 and 60 and ${t.instalmentDay} between 1 and 28`)],
);

export const FD_MATURITY_INSTRUCTIONS = ['renew', 'payout_sb', 'payout_bank'] as const;

/** Fixed deposit terms: principal, term, maturity date and what to do at maturity. */
export const accountFdTerms = pgTable(
  'account_fd_terms',
  {
    accountId: uuid()
      .primaryKey()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    principalPaise: paise().notNull(),
    termMonths: integer().notNull(),
    maturityDate: isoDate().notNull(),
    maturityInstruction: text().$type<(typeof FD_MATURITY_INSTRUCTIONS)[number]>().notNull().default('payout_sb'),
  },
  (t) => [
    check('fd_terms_chk', sql`${t.principalPaise} > 0 and ${t.termMonths} between 6 and 120`),
    check('fd_instruction_chk', oneOf(t.maturityInstruction, FD_MATURITY_INSTRUCTIONS)),
  ],
);
