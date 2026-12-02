/**
 * Permission keys and role defaults (PRD §2.2). The role picked when adding staff pre-fills these;
 * per-person overrides (grant/revoke) are applied on top. Stored in the DB by the seed so the
 * society can change them later without code changes.
 */
export type RoleCode = 'SUPER_ADMIN' | 'BRANCH_MANAGER' | 'CASHIER' | 'ACCOUNTANT' | 'LOAN_OFFICER' | 'RECOVERY_AGENT' | 'DATA_ENTRY';

export const ROLES: { code: RoleCode; name: string; description: string }[] = [
  { code: 'SUPER_ADMIN', name: 'Super Admin', description: 'Everything; approves loans, top-ups, reversals; manages staff and settings' },
  { code: 'BRANCH_MANAGER', name: 'Branch Manager', description: 'Approves loans, manages branch staff' },
  { code: 'CASHIER', name: 'Cashier', description: 'Collects deposits & EMIs, pays withdrawals' },
  { code: 'ACCOUNTANT', name: 'Accountant', description: 'Cash book, ledgers and reports' },
  { code: 'LOAN_OFFICER', name: 'Loan Officer', description: 'Loan applications and documents' },
  { code: 'RECOVERY_AGENT', name: 'Recovery Agent', description: 'Field collections and overdue follow-up' },
  { code: 'DATA_ENTRY', name: 'Data Entry', description: 'Member records only — no cash' },
];

const MODULES = {
  members: 'Members (KYC, profiles, registration requests)',
  deposits: 'Deposits (savings, RD, FD, compulsory)',
  repayments: 'Repayments (EMI collection, receipts)',
  withdrawals: 'Withdrawals (pay out from savings)',
  loans: 'Loans (applications, sanction, disbursal)',
  reports: 'Reports (cash book, ledgers, collections)',
  staff_settings: 'Staff & settings',
} as const;
type ModuleKey = keyof typeof MODULES;
const ACTIONS = { view: 'View', create: 'Create', edit: 'Edit', approve: 'Approve' } as const;

const CAPABILITIES = {
  superadmin: 'Super-admin-only screens (daily top-up, add staff, society settings, limit rules)',
  'dashboard.society': 'Society-wide dashboard (totals, portfolio, all counters)',
  'cash.post': 'Post cash entries at a counter (within the daily work limit)',
  'audit.view': 'View the audit log',
  'limits.topup': 'Top up daily work limits (with OTP)',
  'settings.society': 'Change society settings',
} as const;

export const ALL_PERMISSIONS: { key: string; description: string }[] = [
  ...Object.entries(MODULES).flatMap(([m, label]) => Object.entries(ACTIONS).map(([a, verb]) => ({ key: `${m}.${a}`, description: `${verb} · ${label}` }))),
  ...Object.entries(CAPABILITIES).map(([key, description]) => ({ key, description })),
];

/** "VCEA"-style shorthand from the PRD matrix → permission keys. */
function grid(spec: Partial<Record<ModuleKey, string>>): string[] {
  const map: Record<string, keyof typeof ACTIONS> = { V: 'view', C: 'create', E: 'edit', A: 'approve' };
  return Object.entries(spec).flatMap(([m, letters]) => [...(letters ?? '')].map((l) => `${m}.${map[l]}`));
}

export const ROLE_DEFAULTS: Record<RoleCode, string[]> = {
  SUPER_ADMIN: ALL_PERMISSIONS.map((p) => p.key),
  BRANCH_MANAGER: [...grid({ members: 'VCEA', deposits: 'VCEA', repayments: 'VCEA', withdrawals: 'VCEA', loans: 'VCEA', reports: 'V' }), 'dashboard.society', 'cash.post'],
  CASHIER: [...grid({ members: 'VC', deposits: 'VC', repayments: 'VC', withdrawals: 'VC', loans: 'V', reports: 'V' }), 'cash.post'],
  ACCOUNTANT: [...grid({ members: 'V', deposits: 'VCE', repayments: 'VCE', withdrawals: 'VC', loans: 'V', reports: 'VC' }), 'dashboard.society', 'cash.post'],
  LOAN_OFFICER: [...grid({ members: 'V', repayments: 'VC', loans: 'VCE', reports: 'V' }), 'cash.post'],
  RECOVERY_AGENT: [...grid({ members: 'V', repayments: 'VC', loans: 'V' }), 'cash.post'],
  DATA_ENTRY: grid({ members: 'VCE' }),
};

export type PermissionOverride = { permissionKey: string; effect: 'grant' | 'revoke' };

/** The 7 module rows of the Add staff → Permissions grid, in form order. */
export const PERMISSION_MODULES = Object.entries(MODULES).map(([key, label]) => ({ key: key as ModuleKey, label }));
export const PERMISSION_ACTIONS = Object.keys(ACTIONS) as (keyof typeof ACTIONS)[];
export type PermissionMatrix = Record<ModuleKey, Record<keyof typeof ACTIONS, boolean>>;

/** The grid view (module → view/create/edit/approve) of a permission set. */
export function matrixFrom(perms: Set<string>): PermissionMatrix {
  return Object.fromEntries(
    PERMISSION_MODULES.map((m) => [m.key, Object.fromEntries(PERMISSION_ACTIONS.map((a) => [a, perms.has(`${m.key}.${a}`)]))]),
  ) as PermissionMatrix;
}

/** Minimal grant/revoke list that turns the role's defaults into `matrix` (capabilities untouched). */
export function overridesFor(role: RoleCode, matrix: PermissionMatrix, roleDefaults: string[] = ROLE_DEFAULTS[role]): PermissionOverride[] {
  const defaults = new Set(roleDefaults);
  const out: PermissionOverride[] = [];
  for (const m of PERMISSION_MODULES) {
    for (const a of PERMISSION_ACTIONS) {
      const key = `${m.key}.${a}`;
      const wanted = matrix[m.key][a];
      if (wanted && !defaults.has(key)) out.push({ permissionKey: key, effect: 'grant' });
      if (!wanted && defaults.has(key)) out.push({ permissionKey: key, effect: 'revoke' });
    }
  }
  return out;
}

/** Role defaults ± per-staff overrides. `roleDefaults` lets callers pass the DB copy. */
export function effectivePermissions(role: RoleCode, overrides: PermissionOverride[] = [], roleDefaults: string[] = ROLE_DEFAULTS[role]): Set<string> {
  const set = new Set(roleDefaults);
  for (const o of overrides) {
    if (o.effect === 'grant') set.add(o.permissionKey);
    else set.delete(o.permissionKey);
  }
  return set;
}
