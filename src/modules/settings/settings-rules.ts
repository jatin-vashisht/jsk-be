import { rupees } from '../../common/money';
import type { RoleCode } from '../access/permissions';

/** Pure rules for the Settings screens (unit-tested without a database). */

export const RESET_AT_LABELS = { '23:59': '11:59 PM', '21:00': '9:00 PM', '06:00': '6:00 AM next day' } as const;
export const PREPARE_AT_LABELS = { '08:30': '8:30 AM', '09:00': '9:00 AM', '09:30': '9:30 AM' } as const;
export const TOP_UP_BY_LABELS = { superadmin: 'Super admin only', superadmin_and_bm: 'Super admin + branch managers' } as const;

/** One row of the "Default limits by role" table; `index` is its position in the request (null = unchanged). */
export type RoleLimitRow = { role: RoleCode; name: string; handlesCash: boolean; dailyLimitPaise: number; maxSinglePaise: number; index: number | null };

/**
 * Cross-checks the limits against each other (the frontend's limitRulesSchema rules):
 * a role's default can't be above the per-day maximum, the largest single entry can't be above the
 * role's daily default, cash roles need a limit, and Data Entry handles no cash.
 */
export function limitRuleErrors(maxTopUpPaise: number, rows: RoleLimitRow[]): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const r of rows) {
    const at = (field: 'dailyLimitPaise' | 'maxSinglePaise') => `roleDefaults.${r.index}.${field}`;
    if (!r.handlesCash) {
      if (r.index !== null && (r.dailyLimitPaise !== 0 || r.maxSinglePaise !== 0)) errors[at('dailyLimitPaise')] = "Data Entry staff don't handle cash";
      continue;
    }
    if (r.dailyLimitPaise > maxTopUpPaise) {
      if (r.index !== null) errors[at('dailyLimitPaise')] = 'Above the daily maximum';
      else errors.maxTopUpPaise ??= `Lower than the ${r.name} default (${rupees(r.dailyLimitPaise)})`;
    } else if (r.index !== null && r.dailyLimitPaise <= 0) {
      errors[at('dailyLimitPaise')] = 'Set a daily limit above ₹0';
    }
    if (r.index !== null && r.dailyLimitPaise > 0 && r.maxSinglePaise > r.dailyLimitPaise) errors[at('maxSinglePaise')] = 'More than the daily limit';
  }
  return errors;
}
