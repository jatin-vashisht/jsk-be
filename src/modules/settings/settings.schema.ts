import { boolean, check, integer, pgTable, text } from 'drizzle-orm/pg-core';
import { createdAt, id, oneOf, paise } from '../../db/columns';

/** Settings & organisation (backend plan M5). More settings tables arrive with their modules. */

export const BRANCH_KINDS = ['office', 'field_zone'] as const;

export const branches = pgTable(
  'branches',
  {
    id: id(),
    code: text().notNull().unique(),
    name: text().notNull(),
    kind: text().$type<(typeof BRANCH_KINDS)[number]>().notNull().default('office'),
    active: boolean().notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [check('branches_kind_chk', oneOf(t.kind, BRANCH_KINDS))],
);

/** Loan products (Personal, Business…). Rate history and limits are added with the Loans module. */
export const loanSchemes = pgTable('loan_schemes', {
  id: id(),
  code: text().notNull().unique(),
  name: text().notNull(),
  rateBp: integer().notNull(),
  maxAmountPaise: paise().notNull(),
  tenuresMonths: integer().array().notNull(),
  guarantorsRequired: integer().notNull().default(2),
  active: boolean().notNull().default(true),
  createdAt: createdAt(),
});
