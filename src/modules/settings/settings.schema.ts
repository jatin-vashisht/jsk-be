import { sql } from 'drizzle-orm';
import { boolean, check, integer, pgTable, text } from 'drizzle-orm/pg-core';
import { createdAt, id, oneOf, paise, updatedAt } from '../../db/columns';
import { roles } from '../access/access.schema';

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
    sortOrder: integer().notNull().default(0), // display order in lists and selects
    createdAt: createdAt(),
  },
  (t) => [check('branches_kind_chk', oneOf(t.kind, BRANCH_KINDS))],
);

/**
 * Society-wide settings: exactly one row (id = 1). Only what the built modules need so far;
 * the Settings module adds the profile, fees, notification and security columns.
 */
export const societySettings = pgTable(
  'society_settings',
  {
    id: integer().primaryKey().default(1),
    registeredName: text().notNull(),
    staffSeatLimit: integer().notNull().default(15), // plan: "15 staff logins"
    updatedAt: updatedAt(),
  },
  (t) => [check('society_settings_single_row_chk', sql`${t.id} = 1`)],
);

/** Default daily work limit per role (PRD §2.3), pre-filled on Add staff. */
export const roleDefaultLimits = pgTable('role_default_limits', {
  roleCode: text()
    .primaryKey()
    .references(() => roles.code, { onDelete: 'cascade' }),
  dailyLimitPaise: paise().notNull(),
  maxSinglePaise: paise().notNull(),
});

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
