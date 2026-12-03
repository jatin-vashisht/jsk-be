import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { createdAt, id, isoDate, oneOf, paise, tstz, updatedAt } from '../../db/columns';
import { permissions, roles } from '../access/access.schema';
import { branches } from '../settings/settings.schema';

/** Staff accounts (backend plan M4; PRD §5.29–5.31). */

export const STAFF_STATUSES = ['draft', 'active', 'disabled'] as const;
export type StaffStatus = (typeof STAFF_STATUSES)[number];
export const GENDERS = ['male', 'female', 'other'] as const;
export const EMPLOYMENT_TYPES = ['permanent', 'contract', 'probation'] as const;
export type LimitCounts = { deposits: boolean; withdrawals: boolean; emis: boolean; fees: boolean; transfers: boolean };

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
    // Personal details (as per Aadhaar). Nullable in the DB only because the seeded super admin may lack them.
    fatherName: text(),
    dateOfBirth: isoDate(),
    gender: text().$type<(typeof GENDERS)[number]>(),
    aadhaarEnc: text(), // AES-256-GCM; never returned by the API
    aadhaarLast4: text(),
    panEnc: text(),
    address: text(),
    // Role & branch
    reportsToStaffId: uuid().references((): AnyPgColumn => staff.id),
    joiningDate: isoDate(),
    employmentType: text().$type<(typeof EMPLOYMENT_TYPES)[number]>(),
    // Login & access
    loginHours: text(), // preset key (staff-rules.ts); null = no restriction (super admin)
    officeNetworkOnly: boolean().notNull().default(false),
    // Daily work limit profile (used by the Daily limits module)
    suggestedLimitPaise: paise().notNull().default(0),
    maxSinglePaise: paise().notNull().default(0),
    limitCounts: jsonb().$type<LimitCounts>(),
    canRequestMore: boolean().notNull().default(true),
    createdByStaffId: uuid(),
    disabledAt: tstz(),
    disabledReason: text(),
    // Settings → My profile / Security & login (the person's own choices)
    nameOnReceipts: text(),
    startPage: text().notNull().default('dashboard'),
    language: text().notNull().default('en'),
    signInAlerts: boolean().notNull().default(true), // email when the account signs in from a new device
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('staff_status_chk', oneOf(t.status, STAFF_STATUSES)),
    check('staff_gender_chk', sql`${t.gender} is null or ${oneOf(t.gender, GENDERS)}`),
    check('staff_employment_chk', sql`${t.employmentType} is null or ${oneOf(t.employmentType, EMPLOYMENT_TYPES)}`),
    check('staff_limits_chk', sql`${t.suggestedLimitPaise} >= 0 and ${t.maxSinglePaise} >= 0`),
    index('staff_branch_idx').on(t.branchId),
  ],
);

export const staffCredentials = pgTable('staff_credentials', {
  staffId: uuid()
    .primaryKey()
    .references(() => staff.id, { onDelete: 'cascade' }),
  passwordHash: text().notNull(),
  mustChange: boolean().notNull().default(false),
  failedCount: integer().notNull().default(0),
  lockedUntil: tstz(),
  tempPasswordExpiresAt: tstz(), // set while mustChange is true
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

/** Half-filled Add staff forms ("Save draft"). Aadhaar is never stored in a draft. */
export const staffDrafts = pgTable('staff_drafts', {
  id: id(),
  data: jsonb().$type<Record<string, unknown>>().notNull(),
  createdByStaffId: uuid().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Settings → Notification preferences: per person, per event, per channel. No row = the default. */
export const staffNotificationPreferences = pgTable(
  'staff_notification_preferences',
  {
    staffId: uuid()
      .notNull()
      .references(() => staff.id, { onDelete: 'cascade' }),
    eventCode: text().notNull(),
    inApp: boolean().notNull(),
    email: boolean().notNull(),
    sms: boolean().notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.staffId, t.eventCode] })],
);
