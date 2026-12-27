import { inArray } from 'drizzle-orm';
import { ALL_PERMISSIONS, ROLE_DEFAULTS, ROLES } from '../../modules/access/permissions';
import { permissions, rolePermissions, roles } from '../../modules/access/access.schema';
import { branches, depositSchemes, limitRules, loanSchemes, roleDefaultLimits, societySettings } from '../../modules/settings/settings.schema';
import type { RoleCode } from '../../modules/access/permissions';
import { GL_HEADS } from '../../modules/cash/ledger-rules';
import { glHeads } from '../../modules/cash/cash.schema';
import type { Db } from '../db.module';

/**
 * Reference data every environment needs: roles, permission keys, role defaults, branches,
 * loan and deposit schemes, society settings and limit rules. Idempotent (safe to run again). Values come from the PRD and the frontend mock;
 * rates and limits are ⚖ to be confirmed by the society (open questions in docs/TRACKER.md).
 */
export const BRANCHES = [
  { code: 'HO', name: 'Head Office, Badli', kind: 'office' },
  { code: 'BADLI', name: 'Badli Branch', kind: 'office' },
  { code: 'FN', name: 'Field · North zone', kind: 'field_zone' },
  { code: 'FS', name: 'Field · South zone', kind: 'field_zone' },
] as const;

/** Society rule (Dec 2026): every loan scheme is 1.5 % a month on the reducing balance = 1800 bp a year. */
export const LOAN_RATE_BP = 1800;

export const LOAN_SCHEMES = [
  { code: 'PERSONAL', name: 'Personal', rateBp: LOAN_RATE_BP, maxAmountPaise: 300_000_00, tenuresMonths: [12, 18, 24, 36], guarantorsRequired: 2 },
  { code: 'BUSINESS', name: 'Business', rateBp: LOAN_RATE_BP, maxAmountPaise: 500_000_00, tenuresMonths: [12, 24, 36, 48], guarantorsRequired: 2 },
  { code: 'EDUCATION', name: 'Education', rateBp: LOAN_RATE_BP, maxAmountPaise: 400_000_00, tenuresMonths: [12, 24, 36, 48], guarantorsRequired: 1 },
  { code: 'HOUSING', name: 'Housing', rateBp: LOAN_RATE_BP, maxAmountPaise: 1_000_000_00, tenuresMonths: [36, 48, 60], guarantorsRequired: 2 },
  { code: 'VEHICLE', name: 'Vehicle', rateBp: LOAN_RATE_BP, maxAmountPaise: 300_000_00, tenuresMonths: [12, 24, 36], guarantorsRequired: 2 },
  { code: 'EMERGENCY', name: 'Emergency', rateBp: LOAN_RATE_BP, maxAmountPaise: 100_000_00, tenuresMonths: [6, 12, 18], guarantorsRequired: 1 },
] as const;

/** Society settings → Interest rates → Deposits (PRD §5.33d). ⚖ FD bands are an open question (Q6). */
export const DEPOSIT_SCHEMES = [
  { code: 'SAVINGS', name: 'Savings', product: 'SB', rateBp: 400 },
  { code: 'THRIFT', name: 'Compulsory thrift', product: 'CD', rateBp: 500 },
  { code: 'RD', name: 'Recurring deposit', product: 'RD', rateBp: 650 },
  { code: 'FD_2Y', name: 'Fixed deposit (2 years)', product: 'FD', rateBp: 750 },
] as const;

/** PRD §2.3 default daily work limits (Settings → Daily limit rules). 0 = no cash (or no limit for the super admin). */
export const ROLE_DEFAULT_LIMITS: Record<RoleCode, { daily: number; maxSingle: number }> = {
  SUPER_ADMIN: { daily: 0, maxSingle: 0 },
  BRANCH_MANAGER: { daily: 200_000_00, maxSingle: 100_000_00 },
  CASHIER: { daily: 100_000_00, maxSingle: 50_000_00 },
  ACCOUNTANT: { daily: 125_000_00, maxSingle: 50_000_00 },
  LOAN_OFFICER: { daily: 50_000_00, maxSingle: 50_000_00 },
  RECOVERY_AGENT: { daily: 50_000_00, maxSingle: 25_000_00 },
  DATA_ENTRY: { daily: 0, maxSingle: 0 },
};

export const SOCIETY_NAME = 'Jai Shri Vishnu Co-operative Thrift & Credit Society Ltd.';

export type BranchCode = (typeof BRANCHES)[number]['code'];
export type SchemeCode = (typeof LOAN_SCHEMES)[number]['code'];
export type DepositSchemeCode = (typeof DEPOSIT_SCHEMES)[number]['code'];
export type ReferenceIds = { branches: Record<BranchCode, string>; schemes: Record<SchemeCode, string>; depositSchemes: Record<DepositSchemeCode, string> };

export async function seedReference(db: Db): Promise<ReferenceIds> {
  await db
    .insert(roles)
    .values(ROLES.map((r, i) => ({ ...r, sortOrder: i })))
    .onConflictDoNothing();
  await db.insert(permissions).values(ALL_PERMISSIONS).onConflictDoNothing();
  await db
    .insert(rolePermissions)
    .values(Object.entries(ROLE_DEFAULTS).flatMap(([roleCode, keys]) => keys.map((permissionKey) => ({ roleCode, permissionKey }))))
    .onConflictDoNothing();
  await db
    .insert(branches)
    .values(BRANCHES.map((b, i) => ({ ...b, sortOrder: i })))
    .onConflictDoNothing();
  await db
    .insert(loanSchemes)
    .values(LOAN_SCHEMES.map((s, i) => ({ ...s, tenuresMonths: [...s.tenuresMonths], sortOrder: i })))
    .onConflictDoNothing();
  await db
    .insert(depositSchemes)
    .values(DEPOSIT_SCHEMES.map((s, i) => ({ ...s, sortOrder: i })))
    .onConflictDoNothing();

  await db
    .insert(roleDefaultLimits)
    .values(Object.entries(ROLE_DEFAULT_LIMITS).map(([roleCode, l]) => ({ roleCode, dailyLimitPaise: l.daily, maxSinglePaise: l.maxSingle })))
    .onConflictDoNothing();
  // Settings rows keep their column defaults (PRD §5.33); re-seeding never overwrites the society's changes.
  await db.insert(societySettings).values({ id: 1, registeredName: SOCIETY_NAME, staffSeatLimit: 15 }).onConflictDoNothing();
  await db.insert(limitRules).values({ id: 1 }).onConflictDoNothing();
  await db
    .insert(glHeads)
    .values(GL_HEADS.map((g, i) => ({ ...g, sortOrder: i })))
    .onConflictDoNothing();

  const b = await db.select({ id: branches.id, code: branches.code }).from(branches).where(inArray(branches.code, BRANCHES.map((x) => x.code)));
  const s = await db.select({ id: loanSchemes.id, code: loanSchemes.code }).from(loanSchemes).where(inArray(loanSchemes.code, LOAN_SCHEMES.map((x) => x.code)));
  const d = await db.select({ id: depositSchemes.id, code: depositSchemes.code }).from(depositSchemes).where(inArray(depositSchemes.code, DEPOSIT_SCHEMES.map((x) => x.code)));
  return {
    branches: Object.fromEntries(b.map((r) => [r.code, r.id])) as ReferenceIds['branches'],
    schemes: Object.fromEntries(s.map((r) => [r.code, r.id])) as ReferenceIds['schemes'],
    depositSchemes: Object.fromEntries(d.map((r) => [r.code, r.id])) as ReferenceIds['depositSchemes'],
  };
}
