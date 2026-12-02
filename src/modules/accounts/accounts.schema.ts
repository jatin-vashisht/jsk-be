import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, isoDate, oneOf, paise, updatedAt } from '../../db/columns';
import { members } from '../members/members.schema';
import { branches } from '../settings/settings.schema';

/**
 * Deposit accounts (backend plan M7): savings (SB), compulsory deposit (CD), RD, FD, share capital.
 * `balancePaise` / `blockedPaise` are caches that only the PostingService may change.
 * RD/FD terms, liens and standing instructions arrive with the Deposits module.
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
    rateBp: integer().notNull().default(0),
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
