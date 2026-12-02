import { inArray } from 'drizzle-orm';
import { ALL_PERMISSIONS, ROLE_DEFAULTS, ROLES } from '../../modules/access/permissions';
import { permissions, rolePermissions, roles } from '../../modules/access/access.schema';
import { branches, loanSchemes } from '../../modules/settings/settings.schema';
import type { Db } from '../db.module';

/**
 * Reference data every environment needs: roles, permission keys, role defaults, branches and
 * loan schemes. Idempotent (safe to run again). Values come from the PRD and the frontend mock;
 * rates and limits are ⚖ to be confirmed by the society (open questions in docs/TRACKER.md).
 */
export const BRANCHES = [
  { code: 'HO', name: 'Head Office, Badli', kind: 'office' },
  { code: 'BADLI', name: 'Badli Branch', kind: 'office' },
  { code: 'FN', name: 'Field · North zone', kind: 'field_zone' },
  { code: 'FS', name: 'Field · South zone', kind: 'field_zone' },
] as const;

export const LOAN_SCHEMES = [
  { code: 'PERSONAL', name: 'Personal', rateBp: 1200, maxAmountPaise: 300_000_00, tenuresMonths: [12, 18, 24, 36], guarantorsRequired: 2 },
  { code: 'BUSINESS', name: 'Business', rateBp: 1150, maxAmountPaise: 500_000_00, tenuresMonths: [12, 24, 36, 48], guarantorsRequired: 2 },
  { code: 'EDUCATION', name: 'Education', rateBp: 1200, maxAmountPaise: 400_000_00, tenuresMonths: [12, 24, 36, 48], guarantorsRequired: 1 },
  { code: 'HOUSING', name: 'Housing', rateBp: 950, maxAmountPaise: 1_000_000_00, tenuresMonths: [36, 48, 60], guarantorsRequired: 2 },
  { code: 'VEHICLE', name: 'Vehicle', rateBp: 1200, maxAmountPaise: 300_000_00, tenuresMonths: [12, 24, 36], guarantorsRequired: 2 },
  { code: 'EMERGENCY', name: 'Emergency', rateBp: 1200, maxAmountPaise: 100_000_00, tenuresMonths: [6, 12, 18], guarantorsRequired: 1 },
] as const;

export type BranchCode = (typeof BRANCHES)[number]['code'];
export type SchemeCode = (typeof LOAN_SCHEMES)[number]['code'];
export type ReferenceIds = { branches: Record<BranchCode, string>; schemes: Record<SchemeCode, string> };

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
    .values(BRANCHES.map((b) => ({ ...b })))
    .onConflictDoNothing();
  await db
    .insert(loanSchemes)
    .values(LOAN_SCHEMES.map((s) => ({ ...s, tenuresMonths: [...s.tenuresMonths] })))
    .onConflictDoNothing();

  const b = await db.select({ id: branches.id, code: branches.code }).from(branches).where(inArray(branches.code, BRANCHES.map((x) => x.code)));
  const s = await db.select({ id: loanSchemes.id, code: loanSchemes.code }).from(loanSchemes).where(inArray(loanSchemes.code, LOAN_SCHEMES.map((x) => x.code)));
  return {
    branches: Object.fromEntries(b.map((r) => [r.code, r.id])) as ReferenceIds['branches'],
    schemes: Object.fromEntries(s.map((r) => [r.code, r.id])) as ReferenceIds['schemes'],
  };
}
