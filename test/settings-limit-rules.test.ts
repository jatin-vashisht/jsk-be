import { desc, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { auditLog } from '../src/modules/audit/audit.schema';
import { roleDefaultLimits } from '../src/modules/settings/settings.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Settings → Daily limit rules (PRD §5.33e, Figma 57-5511). Super admin only. */
const URL = '/api/v1/settings/limit-rules';

describe('Daily limit rules', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: TestStaff;
  let adminCookie: string;

  const patch = (body: unknown, cookie = adminCookie) => t.request().patch(URL).set('Cookie', cookie).send(body as object);
  const lastAudit = async () => (await t.db.select().from(auditLog).where(eq(auditLog.action, 'settings.limit_rules.updated')).orderBy(desc(auditLog.at)).limit(1))[0];

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    await createStaff(t.db, ref, { role: 'CASHIER' });
    await createStaff(t.db, ref, { role: 'CASHIER' });
    await createStaff(t.db, ref, { role: 'CASHIER', status: 'disabled' });
    await createStaff(t.db, ref, { role: 'RECOVERY_AGENT' });
    adminCookie = await signIn(t, 'krishna.v');
  });

  it('returns the rules, the role defaults table (PRD §2.3) with staff counts, and the choices', async () => {
    const { body } = await t.request().get(URL).set('Cookie', adminCookie).expect(200);
    expect(body).toMatchObject({
      enforce: true,
      resetAt: '23:59',
      maxTopUpPaise: 300_000_00,
      carryForward: false,
      counts: { deposits: true, withdrawals: true, emis: true, loanPayouts: true, fees: true, transfers: false },
      topUpBy: 'superadmin',
      bmTopUpCapPaise: 100_000_00,
      requireOtp: true,
      allowRequests: true,
      warnAtPercent: 90,
      prepareAt: '09:00',
      cashPayoutCapPaise: 20_000_00,
      updatedBy: null,
    });
    expect(body.roleDefaults).toEqual([
      { role: { code: 'BRANCH_MANAGER', name: 'Branch Manager' }, activeStaff: 0, handlesCash: true, dailyLimitPaise: 200_000_00, maxSinglePaise: 100_000_00 },
      { role: { code: 'CASHIER', name: 'Cashier' }, activeStaff: 2, handlesCash: true, dailyLimitPaise: 100_000_00, maxSinglePaise: 50_000_00 },
      { role: { code: 'ACCOUNTANT', name: 'Accountant' }, activeStaff: 0, handlesCash: true, dailyLimitPaise: 125_000_00, maxSinglePaise: 50_000_00 },
      { role: { code: 'LOAN_OFFICER', name: 'Loan Officer' }, activeStaff: 0, handlesCash: true, dailyLimitPaise: 50_000_00, maxSinglePaise: 50_000_00 },
      { role: { code: 'RECOVERY_AGENT', name: 'Recovery Agent' }, activeStaff: 1, handlesCash: true, dailyLimitPaise: 50_000_00, maxSinglePaise: 25_000_00 },
      { role: { code: 'DATA_ENTRY', name: 'Data Entry' }, activeStaff: 0, handlesCash: false, dailyLimitPaise: 0, maxSinglePaise: 0 },
    ]);
    expect(body.options).toEqual({
      resetAt: [
        { value: '23:59', label: '11:59 PM' },
        { value: '21:00', label: '9:00 PM' },
        { value: '06:00', label: '6:00 AM next day' },
      ],
      prepareAt: [
        { value: '08:30', label: '8:30 AM' },
        { value: '09:00', label: '9:00 AM' },
        { value: '09:30', label: '9:30 AM' },
      ],
      warnAtPercent: [75, 80, 90, 95],
      topUpBy: [
        { value: 'superadmin', label: 'Super admin only' },
        { value: 'superadmin_and_bm', label: 'Super admin + branch managers' },
      ],
    });
    expect(body.appliesFrom).toBe('2026-11-13');
  });

  it('is super admin only (settings.society)', async () => {
    await t.request().get(URL).expect(401);
    for (const role of ['BRANCH_MANAGER', 'CASHIER', 'ACCOUNTANT', 'DATA_ENTRY'] as const) {
      const s = await createStaff(t.db, ref, { role });
      const cookie = await signIn(t, s.username);
      await t.request().get(URL).set('Cookie', cookie).expect(403);
      await patch({ requireOtp: false }, cookie).expect(403);
    }
  });

  it('saves a single switch (Security page "Confirm top-ups with OTP") and audits just that', async () => {
    const { body } = await patch({ requireOtp: false }).expect(200);
    expect(body.requireOtp).toBe(false);
    expect(body.updatedBy).toEqual({ staffNo: admin.staffNo, fullName: admin.fullName });
    const a = await lastAudit();
    expect(a.before).toEqual({ requireOtp: true });
    expect(a.after).toEqual({ requireOtp: false });
    const me = await t.request().get('/api/v1/me/security').set('Cookie', adminCookie).expect(200);
    expect(me.body.topUpOtp).toBe(false);
  });

  it('saves the whole form', async () => {
    const { body } = await patch({
      enforce: false,
      resetAt: '21:00',
      maxTopUpPaise: 250_000_00,
      carryForward: true,
      counts: { transfers: true, fees: false },
      topUpBy: 'superadmin_and_bm',
      allowRequests: false,
      warnAtPercent: 80,
      prepareAt: '08:30',
      roleDefaults: [{ role: 'CASHIER', dailyLimitPaise: 120_000_00, maxSinglePaise: 60_000_00 }],
    }).expect(200);
    expect(body).toMatchObject({
      enforce: false,
      resetAt: '21:00',
      maxTopUpPaise: 250_000_00,
      carryForward: true,
      counts: { deposits: true, withdrawals: true, emis: true, loanPayouts: true, fees: false, transfers: true },
      topUpBy: 'superadmin_and_bm',
      allowRequests: false,
      warnAtPercent: 80,
      prepareAt: '08:30',
    });
    expect(body.roleDefaults[1]).toMatchObject({ role: { code: 'CASHIER' }, dailyLimitPaise: 120_000_00, maxSinglePaise: 60_000_00 });
    const a = await lastAudit();
    expect(a.before).toMatchObject({ roleDefaults: { CASHIER: { dailyLimitPaise: 100_000_00, maxSinglePaise: 50_000_00 } }, counts: { fees: true, transfers: false } });
    expect(a.after).toMatchObject({ roleDefaults: { CASHIER: { dailyLimitPaise: 120_000_00, maxSinglePaise: 60_000_00 } }, counts: { fees: false, transfers: true } });
  });

  it('new role defaults pre-fill the Add staff form', async () => {
    await patch({ roleDefaults: [{ role: 'RECOVERY_AGENT', dailyLimitPaise: 75_000_00, maxSinglePaise: 25_000_00 }] }).expect(200);
    const opts = await t.request().get('/api/v1/staff/form-options').set('Cookie', adminCookie).expect(200);
    expect(opts.body.roles.find((r: { code: string }) => r.code === 'RECOVERY_AGENT').defaultLimit).toEqual({ dailyPaise: 75_000_00, maxSinglePaise: 25_000_00 });
  });

  it('checks limits against each other (screen messages)', async () => {
    const r1 = await patch({
      roleDefaults: [
        { role: 'BRANCH_MANAGER', dailyLimitPaise: 350_000_00, maxSinglePaise: 100_000_00 },
        { role: 'CASHIER', dailyLimitPaise: 100_000_00, maxSinglePaise: 150_000_00 },
        { role: 'ACCOUNTANT', dailyLimitPaise: 0, maxSinglePaise: 0 },
        { role: 'DATA_ENTRY', dailyLimitPaise: 10_000_00, maxSinglePaise: 0 },
      ],
    }).expect(400);
    expect(r1.body.fieldErrors).toEqual({
      'roleDefaults.0.dailyLimitPaise': 'Above the daily maximum',
      'roleDefaults.1.maxSinglePaise': 'More than the daily limit',
      'roleDefaults.2.dailyLimitPaise': 'Set a daily limit above ₹0',
      'roleDefaults.3.dailyLimitPaise': "Data Entry staff don't handle cash",
    });

    // Lowering the maximum below an existing role default is caught too.
    const r2 = await patch({ maxTopUpPaise: 150_000_00 }).expect(400);
    expect(r2.body.fieldErrors).toEqual({ maxTopUpPaise: 'Lower than the Branch Manager default (₹2,00,000)' });

    const r3 = await patch({ maxTopUpPaise: 5_000_00 }).expect(400);
    expect(r3.body.fieldErrors).toEqual({ maxTopUpPaise: 'At least ₹10,000' });
    const r4 = await patch({ maxTopUpPaise: 1_500_000_00 }).expect(400);
    expect(r4.body.fieldErrors).toEqual({ maxTopUpPaise: 'Up to ₹10,00,000' });
  });

  it('rejects values that are not on the screen', async () => {
    const { body } = await patch({
      resetAt: '22:00',
      prepareAt: '10:00',
      warnAtPercent: 85,
      topUpBy: 'anyone',
      cashPayoutCapPaise: 300_000_00,
      bmTopUpCapPaise: 1_000_50,
      roleDefaults: [
        { role: 'SUPER_ADMIN', dailyLimitPaise: 1_00, maxSinglePaise: 0 },
        { role: 'CASHIER', dailyLimitPaise: 100_000_50, maxSinglePaise: 0 },
      ],
    }).expect(400);
    expect(body.fieldErrors).toEqual({
      resetAt: 'Pick 11:59 PM, 9:00 PM or 6:00 AM',
      prepareAt: 'Pick 8:30, 9:00 or 9:30 AM',
      warnAtPercent: 'Pick 75%, 80%, 90% or 95%',
      topUpBy: 'Pick who can top up',
      cashPayoutCapPaise: 'Up to ₹2,00,000',
      bmTopUpCapPaise: 'Whole rupees only',
      'roleDefaults.0.role': 'Pick a staff role',
      'roleDefaults.1.dailyLimitPaise': 'Whole rupees only',
    });
    const empty = await patch({}).expect(400);
    expect(empty.body.code).toBe('NOTHING_TO_UPDATE');
    const twice = await patch({ roleDefaults: [{ role: 'CASHIER', dailyLimitPaise: 90_000_00, maxSinglePaise: 0 }, { role: 'CASHIER', dailyLimitPaise: 80_000_00, maxSinglePaise: 0 }] }).expect(400);
    expect(twice.body.fieldErrors).toEqual({ 'roleDefaults.1.role': 'This role is listed twice' });
  });

  it('saving the same values again writes no audit entry', async () => {
    await patch({ requireOtp: true, counts: { deposits: true }, roleDefaults: [{ role: 'CASHIER', dailyLimitPaise: 100_000_00, maxSinglePaise: 50_000_00 }] }).expect(200);
    expect(await lastAudit()).toBeUndefined();
  });

  it('a role with no stored default shows ₹0', async () => {
    await t.db.delete(roleDefaultLimits).where(eq(roleDefaultLimits.roleCode, 'ACCOUNTANT'));
    const { body } = await t.request().get(URL).set('Cookie', adminCookie).expect(200);
    expect(body.roleDefaults[2]).toMatchObject({ role: { code: 'ACCOUNTANT' }, dailyLimitPaise: 0, maxSinglePaise: 0 });
    // …and saving one creates it.
    await patch({ roleDefaults: [{ role: 'ACCOUNTANT', dailyLimitPaise: 125_000_00, maxSinglePaise: 50_000_00 }] }).expect(200);
    const [row] = await t.db.select().from(roleDefaultLimits).where(eq(roleDefaultLimits.roleCode, 'ACCOUNTANT'));
    expect(row).toMatchObject({ dailyLimitPaise: 125_000_00, maxSinglePaise: 50_000_00 });
  });

  it('saves nothing when a role row is wrong', async () => {
    await patch({ requireOtp: false, roleDefaults: [{ role: 'CASHIER', dailyLimitPaise: 100_000_00, maxSinglePaise: 150_000_00 }] }).expect(400);
    const { body } = await t.request().get(URL).set('Cookie', adminCookie).expect(200);
    expect(body.requireOtp).toBe(true);
    const [c] = await t.db.select().from(roleDefaultLimits).where(eq(roleDefaultLimits.roleCode, 'CASHIER'));
    expect(c.maxSinglePaise).toBe(50_000_00);
  });

  it('changes apply from tomorrow, counted in India time', async () => {
    t.clock.set('2026-11-12T23:30:00+05:30');
    adminCookie = await signIn(t, 'krishna.v'); // the noon session has idled out
    const { body } = await t.request().get(URL).set('Cookie', adminCookie).expect(200);
    expect(body.appliesFrom).toBe('2026-11-13');
    t.clock.set('2026-11-13T00:10:00+05:30');
    adminCookie = await signIn(t, 'krishna.v');
    const next = await t.request().get(URL).set('Cookie', adminCookie).expect(200);
    expect(next.body.appliesFrom).toBe('2026-11-14');
  });
});
