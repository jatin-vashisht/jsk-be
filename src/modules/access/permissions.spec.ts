import { ALL_PERMISSIONS, effectivePermissions, matrixFrom, overridesFor, PERMISSION_MODULES, ROLE_DEFAULTS, ROLES } from './permissions';

describe('permission matrix (Add staff → Permissions)', () => {
  it('has the 7 modules of the form, each with view/create/edit/approve', () => {
    expect(PERMISSION_MODULES.map((m) => m.key)).toEqual(['members', 'deposits', 'repayments', 'withdrawals', 'loans', 'reports', 'staff_settings']);
    const m = matrixFrom(new Set(ROLE_DEFAULTS.CASHIER));
    expect(m.members).toEqual({ view: true, create: true, edit: false, approve: false });
    expect(m.staff_settings).toEqual({ view: false, create: false, edit: false, approve: false });
  });

  it('turns an edited matrix into the minimal grant/revoke overrides vs the role defaults', () => {
    const m = matrixFrom(new Set(ROLE_DEFAULTS.CASHIER));
    expect(overridesFor('CASHIER', m)).toEqual([]);
    m.reports.create = true;
    m.withdrawals.create = false;
    expect(overridesFor('CASHIER', m)).toEqual([
      { permissionKey: 'withdrawals.create', effect: 'revoke' },
      { permissionKey: 'reports.create', effect: 'grant' },
    ]);
  });

  it('round-trips: role defaults + overrides = the edited matrix', () => {
    const m = matrixFrom(new Set(ROLE_DEFAULTS.LOAN_OFFICER));
    m.members.create = true;
    m.loans.approve = true;
    const effective = effectivePermissions('LOAN_OFFICER', overridesFor('LOAN_OFFICER', m));
    expect(matrixFrom(effective)).toEqual(m);
  });
});

/** PRD §2.2 default matrix: V C E A per module. */
const prd: Record<string, Record<string, string>> = {
  BRANCH_MANAGER: { members: 'VCEA', deposits: 'VCEA', repayments: 'VCEA', withdrawals: 'VCEA', loans: 'VCEA', reports: 'V' },
  CASHIER: { members: 'VC', deposits: 'VC', repayments: 'VC', withdrawals: 'VC', loans: 'V', reports: 'V' },
  ACCOUNTANT: { members: 'V', deposits: 'VCE', repayments: 'VCE', withdrawals: 'VC', loans: 'V', reports: 'VC' },
  LOAN_OFFICER: { members: 'V', repayments: 'VC', loans: 'VCE', reports: 'V' },
  RECOVERY_AGENT: { members: 'V', repayments: 'VC', loans: 'V' },
  DATA_ENTRY: { members: 'VCE' },
};
const letter: Record<string, string> = { V: 'view', C: 'create', E: 'edit', A: 'approve' };

describe('role permissions (PRD §2.2)', () => {
  it('has the seven staff roles', () => {
    expect(ROLES.map((r) => r.code)).toEqual(['SUPER_ADMIN', 'BRANCH_MANAGER', 'CASHIER', 'ACCOUNTANT', 'LOAN_OFFICER', 'RECOVERY_AGENT', 'DATA_ENTRY']);
  });

  it('gives the super admin every permission', () => {
    expect(new Set(ROLE_DEFAULTS.SUPER_ADMIN)).toEqual(new Set(ALL_PERMISSIONS.map((p) => p.key)));
  });

  for (const [role, modules] of Object.entries(prd)) {
    it(`${role} module permissions match the matrix exactly`, () => {
      const expected = Object.entries(modules).flatMap(([m, letters]) => [...letters].map((l) => `${m}.${letter[l]}`));
      const actual = ROLE_DEFAULTS[role as keyof typeof ROLE_DEFAULTS].filter((k) => /^(members|deposits|repayments|withdrawals|loans|reports)\./.test(k));
      expect(new Set(actual)).toEqual(new Set(expected));
    });
  }

  it('lets cash-handling roles post cash, but never data entry', () => {
    for (const r of ['BRANCH_MANAGER', 'CASHIER', 'ACCOUNTANT', 'LOAN_OFFICER', 'RECOVERY_AGENT'] as const) expect(ROLE_DEFAULTS[r]).toContain('cash.post');
    expect(ROLE_DEFAULTS.DATA_ENTRY).not.toContain('cash.post');
  });

  it('shows the society-wide dashboard to super admin, branch manager and accountant only', () => {
    const withDashboard = ROLES.map((r) => r.code).filter((c) => ROLE_DEFAULTS[c].includes('dashboard.society'));
    expect(withDashboard).toEqual(['SUPER_ADMIN', 'BRANCH_MANAGER', 'ACCOUNTANT']);
  });

  it('applies per-staff grants and revokes on top of the role defaults', () => {
    const perms = effectivePermissions('CASHIER', [
      { permissionKey: 'reports.create', effect: 'grant' },
      { permissionKey: 'withdrawals.create', effect: 'revoke' },
    ]);
    expect(perms.has('reports.create')).toBe(true);
    expect(perms.has('withdrawals.create')).toBe(false);
    expect(perms.has('deposits.create')).toBe(true);
  });
});
