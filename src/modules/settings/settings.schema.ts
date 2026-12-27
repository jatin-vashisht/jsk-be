import { sql } from 'drizzle-orm';
import { boolean, check, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, oneOf, paise, updatedAt } from '../../db/columns';
import { roles } from '../access/access.schema';

/** Settings & organisation (backend plan M5, PRD §5.33). */

export const BRANCH_KINDS = ['office', 'field_zone'] as const;
export type BranchKind = (typeof BRANCH_KINDS)[number];

export const branches = pgTable(
  'branches',
  {
    id: id(),
    code: text().notNull().unique(), // HO, BADLI… never changes (printed on numbers and reports)
    name: text().notNull(),
    kind: text().$type<BranchKind>().notNull().default('office'),
    address: text(),
    active: boolean().notNull().default(true),
    sortOrder: integer().notNull().default(0), // display order in lists and selects
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('branches_kind_chk', oneOf(t.kind, BRANCH_KINDS))],
);

/** Sign out after inactivity (Society settings → Security). */
export const INACTIVITY_MINUTES = [15, 30, 60] as const;
/** Withdrawals above this need a manager's countersign (Society settings → Security). */
export const WITHDRAWAL_APPROVAL_ABOVE_PAISE = [20_000_00, 50_000_00, 100_000_00] as const;

/**
 * Society-wide settings: exactly one row (id = 1). Society profile, fees, notifications to members,
 * the staff sign-in policy and the collection target. Rates live on the scheme tables.
 */
export const societySettings = pgTable(
  'society_settings',
  {
    id: integer().primaryKey().default(1),
    // Society profile (printed on receipts, passbooks and statements)
    registeredName: text().notNull(), // read-only in the app: changes need the Registrar's approval
    registrationNo: text(),
    headOffice: text().notNull().default('Head Office, Badli'),
    officePhone: text(),
    officeEmail: text(),
    address: text(),
    staffSeatLimit: integer().notNull().default(15), // plan: "15 staff logins" (changed by the plan, not here)
    // Fees & charges (money in paise, rates in basis points)
    registrationFeePaise: paise().notNull().default(0), // the usual charges (Society settings); the registration form doesn't pre-fill them
    monthlyDepositPaise: paise().notNull().default(1000_00),
    firstCompulsoryDepositPaise: paise().notNull().default(500_00),
    passbookFeePaise: paise().notNull().default(50_00),
    loanProcessingFeeBp: integer().notNull().default(100), // 1 %
    loanProcessingMinPaise: paise().notNull().default(250_00),
    lateFeeBp: integer().notNull().default(25), // 0.25 % of the whole EMI, charged once
    lateFeeGraceDays: integer().notNull().default(15), // no late fee up to this many days after the due date
    // Notifications to members and staff
    smsAfterTransaction: boolean().notNull().default(false),
    emiReminder: boolean().notNull().default(false),
    emiReminderDaysBefore: integer().notNull().default(3),
    guarantorAlert: boolean().notNull().default(true),
    guarantorAlertDaysOverdue: integer().notNull().default(30),
    branchCashSummary: boolean().notNull().default(false),
    branchCashSummaryAt: text().notNull().default('18:00'),
    // Security (every staff login). Two-step login is always on and not stored.
    inactivityMinutes: integer().notNull().default(30),
    withdrawalApprovalAbovePaise: paise().notNull().default(50_000_00),
    // Targets
    collectionTargetBp: integer().notNull().default(9500), // dashboard "target 95%"
    updatedByStaffId: uuid(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('society_settings_single_row_chk', sql`${t.id} = 1`),
    check('society_settings_inactivity_chk', sql`${t.inactivityMinutes} in (15, 30, 60)`),
  ],
);

/** Default daily work limit per role (PRD §2.3), pre-filled on Add staff. */
export const roleDefaultLimits = pgTable('role_default_limits', {
  roleCode: text()
    .primaryKey()
    .references(() => roles.code, { onDelete: 'cascade' }),
  dailyLimitPaise: paise().notNull(),
  maxSinglePaise: paise().notNull(),
});

/**
 * Loan products (Personal, Business…). "New rates apply to new loans only": a loan copies the
 * rate when it is created, so changing it here never touches running loans.
 */
export const loanSchemes = pgTable('loan_schemes', {
  id: id(),
  code: text().notNull().unique(),
  name: text().notNull(),
  rateBp: integer().notNull(),
  maxAmountPaise: paise().notNull(),
  tenuresMonths: integer().array().notNull(),
  guarantorsRequired: integer().notNull().default(2),
  active: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const DEPOSIT_PRODUCTS = ['SB', 'CD', 'RD', 'FD'] as const;
export type DepositProduct = (typeof DEPOSIT_PRODUCTS)[number];

/** Deposit products and their rates (Savings, Compulsory thrift, RD, FD). Accounts copy the rate when opened. */
export const depositSchemes = pgTable(
  'deposit_schemes',
  {
    id: id(),
    code: text().notNull().unique(),
    name: text().notNull(),
    product: text().$type<DepositProduct>().notNull(),
    rateBp: integer().notNull(),
    active: boolean().notNull().default(true),
    sortOrder: integer().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('deposit_schemes_product_chk', oneOf(t.product, DEPOSIT_PRODUCTS))],
);

/** Settings → Daily limit rules (PRD §5.33e). */
export const LIMIT_RESET_TIMES = ['23:59', '21:00', '06:00'] as const;
export const TOP_UP_PREPARE_TIMES = ['08:30', '09:00', '09:30'] as const;
export const WARN_AT_PERCENTS = [75, 80, 90, 95] as const;
export const TOP_UP_BY = ['superadmin', 'superadmin_and_bm'] as const;
export type LimitCountedKinds = { deposits: boolean; withdrawals: boolean; emis: boolean; loanPayouts: boolean; fees: boolean; transfers: boolean };
export const DEFAULT_LIMIT_COUNTS: LimitCountedKinds = { deposits: true, withdrawals: true, emis: true, loanPayouts: true, fees: true, transfers: false };

/** Exactly one row (id = 1). Read by the Daily limits module when it prepares tomorrow's top-up. */
export const limitRules = pgTable(
  'limit_rules',
  {
    id: integer().primaryKey().default(1),
    enforce: boolean().notNull().default(true),
    resetAt: text().$type<(typeof LIMIT_RESET_TIMES)[number]>().notNull().default('23:59'),
    maxTopUpPaise: paise().notNull().default(300_000_00), // per staff member per day
    carryForward: boolean().notNull().default(false),
    counts: jsonb().$type<LimitCountedKinds>().notNull().default(DEFAULT_LIMIT_COUNTS),
    topUpBy: text().$type<(typeof TOP_UP_BY)[number]>().notNull().default('superadmin'),
    bmTopUpCapPaise: paise().notNull().default(100_000_00), // a branch manager's top-ups per day, when allowed
    requireOtp: boolean().notNull().default(true),
    allowRequests: boolean().notNull().default(true),
    warnAtPercent: integer().notNull().default(90),
    prepareAt: text().$type<(typeof TOP_UP_PREPARE_TIMES)[number]>().notNull().default('09:00'),
    cashPayoutCapPaise: paise().notNull().default(20_000_00), // Income Tax Act s. 269T
    updatedByStaffId: uuid(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('limit_rules_single_row_chk', sql`${t.id} = 1`),
    check('limit_rules_reset_chk', oneOf(t.resetAt, LIMIT_RESET_TIMES)),
    check('limit_rules_prepare_chk', oneOf(t.prepareAt, TOP_UP_PREPARE_TIMES)),
    check('limit_rules_topup_by_chk', oneOf(t.topUpBy, TOP_UP_BY)),
  ],
);
