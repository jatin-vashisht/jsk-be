import { boolean, check, index, integer, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, oneOf, tstz, updatedAt } from '../../db/columns';
import { permissions, roles } from '../access/access.schema';
import { branches } from '../settings/settings.schema';

/** Staff accounts (backend plan M4). Profile fields (DOB, address, KYC…) arrive with the Staff module. */

export const STAFF_STATUSES = ['draft', 'active', 'disabled'] as const;
export type StaffStatus = (typeof STAFF_STATUSES)[number];

export const staff = pgTable(
  'staff',
  {
    id: id(),
    staffNo: text().notNull().unique(), // STF-014
    username: text().notNull().unique(), // stored lower-case
    fullName: text().notNull(),
    mobile: text().notNull(),
    email: text().notNull().unique(), // stored lower-case; login and approval OTPs go here
    roleCode: text()
      .notNull()
      .references(() => roles.code),
    branchId: uuid()
      .notNull()
      .references(() => branches.id),
    status: text().$type<StaffStatus>().notNull().default('active'),
    counterLabel: text(), // "Counter 1" — shown on the cashier dashboard
    nameOnReceipts: text(),
    startPage: text().notNull().default('dashboard'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('staff_status_chk', oneOf(t.status, STAFF_STATUSES)), index('staff_branch_idx').on(t.branchId)],
);

export const staffCredentials = pgTable('staff_credentials', {
  staffId: uuid()
    .primaryKey()
    .references(() => staff.id, { onDelete: 'cascade' }),
  passwordHash: text().notNull(),
  mustChange: boolean().notNull().default(false),
  failedCount: integer().notNull().default(0),
  lockedUntil: tstz(),
  changedAt: createdAt(),
});

export const staffPermissionOverrides = pgTable(
  'staff_permission_overrides',
  {
    staffId: uuid()
      .notNull()
      .references(() => staff.id, { onDelete: 'cascade' }),
    permissionKey: text()
      .notNull()
      .references(() => permissions.key, { onDelete: 'cascade' }),
    effect: text().$type<'grant' | 'revoke'>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.staffId, t.permissionKey] }), check('spo_effect_chk', oneOf(t.effect, ['grant', 'revoke']))],
);
