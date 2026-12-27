import { and, desc, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { auditLog } from '../src/modules/audit/audit.schema';
import { loans } from '../src/modules/loans/loans.schema';
import { limitRules, loanSchemes, societySettings } from '../src/modules/settings/settings.schema';
import { staffPermissionOverrides } from '../src/modules/staff/staff.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Settings → Society (PRD §5.33d): profile, interest rates, fees, member notifications, security, target. */
const URL = '/api/v1/settings/society';

describe('Society settings', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: TestStaff;
  let adminCookie: string;

  const profile = () => ({
    registrationNo: 'RCS/DL/1234/2009',
    headOffice: 'Head Office, Badli',
    officePhone: '1127851234',
    officeEmail: 'office@jsk.test',
    address: 'Plot 12, Main Road, Badli, Delhi – 110042',
  });
  const fees = () => ({
    registrationFeePaise: 0,
    monthlyDepositPaise: 1_000_00,
    firstCompulsoryDepositPaise: 500_00,
    passbookFeePaise: 50_00,
    loanProcessingFeeBp: 100,
    loanProcessingMinPaise: 250_00,
    lateFeeBp: 25,
    lateFeeGraceDays: 15,
  });
  const patch = (body: unknown, cookie = adminCookie) => t.request().patch(URL).set('Cookie', cookie).send(body as object);
  const lastAudit = async (action: string) => (await t.db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(desc(auditLog.at)).limit(1))[0];

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    adminCookie = await signIn(t, 'krishna.v');
  });

  describe('GET', () => {
    it('returns every section with the PRD defaults', async () => {
      const { body } = await t.request().get(URL).set('Cookie', adminCookie).expect(200);
      expect(body.profile).toEqual({
        registeredName: 'Jai Shri Vishnu Co-operative Thrift & Credit Society Ltd.',
        registrationNo: null,
        headOffice: 'Head Office, Badli',
        officePhone: null,
        officeEmail: null,
        address: null,
      });
      expect(body.loanSchemes).toEqual([
        { code: 'PERSONAL', name: 'Personal', rateBp: 1800, maxAmountPaise: 300_000_00 },
        { code: 'BUSINESS', name: 'Business', rateBp: 1800, maxAmountPaise: 500_000_00 },
        { code: 'EDUCATION', name: 'Education', rateBp: 1800, maxAmountPaise: 400_000_00 },
        { code: 'HOUSING', name: 'Housing', rateBp: 1800, maxAmountPaise: 1_000_000_00 },
        { code: 'VEHICLE', name: 'Vehicle', rateBp: 1800, maxAmountPaise: 300_000_00 },
        { code: 'EMERGENCY', name: 'Emergency', rateBp: 1800, maxAmountPaise: 100_000_00 },
      ]);
      expect(body.depositSchemes).toEqual([
        { code: 'SAVINGS', name: 'Savings', product: 'SB', rateBp: 400 },
        { code: 'THRIFT', name: 'Compulsory thrift', product: 'CD', rateBp: 500 },
        { code: 'RD', name: 'Recurring deposit', product: 'RD', rateBp: 650 },
        { code: 'FD_2Y', name: 'Fixed deposit (2 years)', product: 'FD', rateBp: 750 },
      ]);
      expect(body.fees).toEqual(fees());
      // Member SMS stays off until the society switches it on (needs DLT registration).
      expect(body.memberNotifications).toEqual({
        smsAfterTransaction: false,
        emiReminder: false,
        emiReminderDaysBefore: 3,
        guarantorAlert: true,
        guarantorAlertDaysOverdue: 30,
        branchCashSummary: false,
        branchCashSummaryAt: '18:00',
      });
      expect(body.security).toEqual({ inactivityMinutes: 30, withdrawalApprovalAbovePaise: 50_000_00, otpEveryLogin: true });
      expect(body.targets).toEqual({ collectionTargetBp: 9500 });
      expect(body.options).toEqual({
        inactivityMinutes: [15, 30, 60],
        withdrawalApprovalAbovePaise: [20_000_00, 50_000_00, 100_000_00],
      });
      expect(body.updatedBy).toBeNull();
    });

    it('is refused without a session and for every role except the super admin', async () => {
      await t.request().get(URL).expect(401);
      for (const role of ['BRANCH_MANAGER', 'CASHIER', 'ACCOUNTANT', 'LOAN_OFFICER', 'RECOVERY_AGENT', 'DATA_ENTRY'] as const) {
        const s = await createStaff(t.db, ref, { role });
        const cookie = await signIn(t, s.username);
        await t.request().get(URL).set('Cookie', cookie).expect(403);
        await patch({ targets: { collectionTargetBp: 9000 } }, cookie).expect(403);
      }
    });

    it('is allowed for anyone given the settings.society permission', async () => {
      const bm = await createStaff(t.db, ref, { role: 'BRANCH_MANAGER' });
      await t.db.insert(staffPermissionOverrides).values({ staffId: bm.id, permissionKey: 'settings.society', effect: 'grant' });
      const cookie = await signIn(t, bm.username);
      await t.request().get(URL).set('Cookie', cookie).expect(200);
    });
  });

  describe('PATCH: society profile', () => {
    it('saves the profile, keeps the registered name, records who changed it and audits the difference', async () => {
      const { body } = await patch({ profile: { ...profile(), registeredName: 'Something Else Ltd.' } }).expect(200);
      expect(body.profile).toEqual({ registeredName: 'Jai Shri Vishnu Co-operative Thrift & Credit Society Ltd.', ...profile() });
      expect(body.updatedBy).toEqual({ staffNo: admin.staffNo, fullName: admin.fullName });
      expect(body.updatedAt).toBe(new Date('2026-11-12T12:00:00+05:30').toISOString());

      const a = await lastAudit('settings.society.updated');
      expect(a.actorId).toBe(admin.id);
      expect(a.before).toEqual({ profile: { registrationNo: null, officePhone: null, officeEmail: null, address: null } });
      expect(a.after).toEqual({ profile: { registrationNo: 'RCS/DL/1234/2009', officePhone: '1127851234', officeEmail: 'office@jsk.test', address: 'Plot 12, Main Road, Badli, Delhi – 110042' } });

      // Optional fields can be cleared again (empty, null or left out).
      const cleared = await patch({ profile: { ...profile(), officePhone: '', officeEmail: '' } }).expect(200);
      expect(cleared.body.profile.officePhone).toBeNull();
      expect(cleared.body.profile.officeEmail).toBeNull();
      const { officeEmail: _e, ...withoutEmail } = profile();
      const nulls = await patch({ profile: { ...withoutEmail, officePhone: null } }).expect(200);
      expect(nulls.body.profile).toMatchObject({ officePhone: null, officeEmail: null });
    });

    it('rejects missing and badly formed fields with the screen messages', async () => {
      const { body } = await patch({ profile: { ...profile(), registrationNo: ' ', headOffice: '', officePhone: '01234', officeEmail: 'office@', address: 'Delhi' } }).expect(400);
      expect(body.fieldErrors).toEqual({
        'profile.registrationNo': 'Enter the registration number',
        'profile.headOffice': 'Enter the head office',
        'profile.officePhone': 'Enter a 10-digit phone number (landline with STD code, or mobile)',
        'profile.officeEmail': 'Enter a valid email',
        'profile.address': 'Enter the registered office address',
      });
    });

    it('needs at least one section, and saving the same values writes no audit entry', async () => {
      const empty = await patch({}).expect(400);
      expect(empty.body.code).toBe('NOTHING_TO_UPDATE');
      await patch({ fees: fees() }).expect(200);
      expect(await lastAudit('settings.society.updated')).toBeUndefined();
    });
  });

  describe('PATCH: interest rates', () => {
    it('changes loan scheme rates and limits for new loans only; running loans keep their rate', async () => {
      const f = factories(t.db, ref);
      const m = await f.member();
      const { loan } = await f.loan(m.id, { scheme: 'BUSINESS', principal: 200_000, rateBp: 1150, months: 24, issuedOn: '2026-06-05' });
      const { body } = await patch({ loanSchemes: [{ code: 'BUSINESS', rateBp: 1100, maxAmountPaise: 600_000_00 }, { code: 'HOUSING', rateBp: 925 }] }).expect(200);
      expect(body.loanSchemes.find((s: { code: string }) => s.code === 'BUSINESS')).toEqual({ code: 'BUSINESS', name: 'Business', rateBp: 1100, maxAmountPaise: 600_000_00 });
      expect(body.loanSchemes.find((s: { code: string }) => s.code === 'HOUSING')).toMatchObject({ rateBp: 925, maxAmountPaise: 1_000_000_00 });
      const [l] = await t.db.select({ rateBp: loans.rateBp }).from(loans).where(eq(loans.id, loan.id));
      expect(l.rateBp).toBe(1150);
      const a = await lastAudit('settings.society.updated');
      expect(a.before).toEqual({ loanSchemes: { BUSINESS: { rateBp: 1800, maxAmountPaise: 500_000_00 }, HOUSING: { rateBp: 1800 } } });
      expect(a.after).toEqual({ loanSchemes: { BUSINESS: { rateBp: 1100, maxAmountPaise: 600_000_00 }, HOUSING: { rateBp: 925 } } });
    });

    it('changes deposit rates', async () => {
      const { body } = await patch({ depositSchemes: [{ code: 'SAVINGS', rateBp: 425 }, { code: 'FD_2Y', rateBp: 775 }] }).expect(200);
      expect(body.depositSchemes.map((d: { rateBp: number }) => d.rateBp)).toEqual([425, 500, 650, 775]);
    });

    it('rejects out-of-range rates, odd amounts, unknown schemes and repeated codes', async () => {
      const bad = await patch({
        loanSchemes: [
          { code: 'PERSONAL', rateBp: 0 },
          { code: 'BUSINESS', rateBp: 2450 },
          { code: 'EDUCATION', maxAmountPaise: 4_000_00 },
          { code: 'HOUSING', maxAmountPaise: 500_000_50 },
          { code: 'VEHICLE', maxAmountPaise: 1_00_00_001_00 },
        ],
        depositSchemes: [{ code: 'RD', rateBp: 1600 }],
      }).expect(400);
      expect(bad.body.fieldErrors).toEqual({
        'loanSchemes.0.rateBp': 'Enter a rate between 0.01% and 24%',
        'loanSchemes.1.rateBp': 'Enter a rate between 0.01% and 24%',
        'loanSchemes.2.maxAmountPaise': 'At least ₹5,000',
        'loanSchemes.3.maxAmountPaise': 'Whole rupees only',
        'loanSchemes.4.maxAmountPaise': 'Up to ₹1,00,00,000',
        'depositSchemes.0.rateBp': 'Enter a rate between 0% and 15%',
      });

      const unknown = await patch({ loanSchemes: [{ code: 'GOLD', rateBp: 1000 }], depositSchemes: [{ code: 'SAVINGS', rateBp: 400 }, { code: 'FD_5Y', rateBp: 800 }] }).expect(400);
      expect(unknown.body.fieldErrors).toEqual({ 'loanSchemes.0.code': 'Unknown scheme', 'depositSchemes.1.code': 'Unknown scheme' });
      const twice = await patch({ depositSchemes: [{ code: 'RD', rateBp: 600 }, { code: 'RD', rateBp: 700 }] }).expect(400);
      expect(twice.body.fieldErrors).toEqual({ 'depositSchemes.1.code': 'This scheme is listed twice' });
    });

    it('saves nothing when any part of the request is wrong (one transaction)', async () => {
      await patch({ profile: profile(), loanSchemes: [{ code: 'GOLD', rateBp: 1000 }] }).expect(400);
      const [row] = await t.db.select().from(societySettings);
      expect(row.registrationNo).toBeNull();
      const [p] = await t.db.select().from(loanSchemes).where(eq(loanSchemes.code, 'PERSONAL'));
      expect(p.rateBp).toBe(1800);
    });
  });

  describe('when the settings rows are missing (database never seeded)', () => {
    it('the screens say so, and sign-in, the dashboard and preferences fall back to the defaults', async () => {
      await t.db.delete(societySettings);
      await t.db.delete(limitRules);
      const s = await t.request().get(URL).set('Cookie', adminCookie).expect(404);
      expect(s.body.message).toBe('Society settings not found.');
      const l = await t.request().get('/api/v1/settings/limit-rules').set('Cookie', adminCookie).expect(404);
      expect(l.body.message).toBe('Daily limit rules not found.');
      t.clock.advance(29 * 60_000); // still signed in: the 30-minute fallback applies
      await t.request().get('/api/v1/auth/me').set('Cookie', adminCookie).expect(200);
      const flows = await t.request().get('/api/v1/dashboard/flows?range=6m').set('Cookie', adminCookie).expect(200);
      expect(flows.body.totals.efficiencyTargetPct).toBe(95);
      const sec = await t.request().get('/api/v1/me/security').set('Cookie', adminCookie).expect(200);
      expect(sec.body.topUpOtp).toBe(true);
      const prefs = await t.request().get('/api/v1/me/notification-preferences').set('Cookie', adminCookie).expect(200);
      expect(prefs.body.events[3].label).toBe('Large withdrawal (over ₹50,000)');
      const opts = await t.request().get('/api/v1/members/form-options').set('Cookie', adminCookie).expect(200);
      expect(opts.body.fees).toEqual({ registrationFeePaise: 0, monthlyDepositPaise: 1_000_00, firstCompulsoryDepositPaise: 500_00, passbookFeePaise: 50_00 });
    });

    it('"last changed by" is empty if that staff record is gone', async () => {
      await t.db.update(societySettings).set({ updatedByStaffId: '00000000-0000-7000-8000-000000000001' });
      const { body } = await t.request().get(URL).set('Cookie', adminCookie).expect(200);
      expect(body.updatedBy).toBeNull();
    });
  });

  describe('PATCH: fees, member notifications, security, target', () => {
    it('saves fees and checks their ranges', async () => {
      const { body } = await patch({ fees: { ...fees(), registrationFeePaise: 150_00, loanProcessingFeeBp: 150, lateFeeBp: 50, lateFeeGraceDays: 10 } }).expect(200);
      expect(body.fees).toMatchObject({ registrationFeePaise: 150_00, loanProcessingFeeBp: 150, lateFeeBp: 50, lateFeeGraceDays: 10 });

      const bad = await patch({ fees: { ...fees(), monthlyDepositPaise: 1_00_000_01_00, passbookFeePaise: 50_50, loanProcessingFeeBp: 1100, lateFeeBp: 600, lateFeeGraceDays: 61, registrationFeePaise: -100 } }).expect(400);
      expect(bad.body.fieldErrors).toEqual({
        'fees.registrationFeePaise': "Can't be negative",
        'fees.monthlyDepositPaise': 'Up to ₹1,00,000',
        'fees.passbookFeePaise': 'Whole rupees only',
        'fees.loanProcessingFeeBp': 'Up to 10%',
        'fees.lateFeeBp': 'Up to 5% of the EMI',
        'fees.lateFeeGraceDays': 'Up to 60 days',
      });
    });

    it('saves member notification switches', async () => {
      const body = { smsAfterTransaction: true, emiReminder: true, emiReminderDaysBefore: 5, guarantorAlert: false, guarantorAlertDaysOverdue: 45, branchCashSummary: true, branchCashSummaryAt: '18:30' };
      const res = await patch({ memberNotifications: body }).expect(200);
      expect(res.body.memberNotifications).toEqual(body);
      const bad = await patch({ memberNotifications: { ...body, emiReminderDaysBefore: 0, guarantorAlertDaysOverdue: 120, branchCashSummaryAt: '25:00' } }).expect(400);
      expect(bad.body.fieldErrors).toEqual({
        'memberNotifications.emiReminderDaysBefore': 'Between 1 and 15 days',
        'memberNotifications.guarantorAlertDaysOverdue': 'Between 1 and 90 days',
        'memberNotifications.branchCashSummaryAt': 'Use a time like 18:00',
      });
    });

    it('two-step login cannot be switched off; inactivity and withdrawal limits only take the listed values', async () => {
      const off = await patch({ security: { inactivityMinutes: 30, withdrawalApprovalAbovePaise: 50_000_00, otpEveryLogin: false } }).expect(400);
      expect(off.body.fieldErrors).toEqual({ 'security.otpEveryLogin': 'Two-step login is required for every staff account' });
      const odd = await patch({ security: { inactivityMinutes: 45, withdrawalApprovalAbovePaise: 30_000_00, otpEveryLogin: true } }).expect(400);
      expect(odd.body.fieldErrors).toEqual({
        'security.inactivityMinutes': 'Pick 15, 30 or 60 minutes',
        'security.withdrawalApprovalAbovePaise': 'Pick ₹20,000, ₹50,000 or ₹1,00,000',
      });
      const ok = await patch({ security: { inactivityMinutes: 60, withdrawalApprovalAbovePaise: 100_000_00, otpEveryLogin: true } }).expect(200);
      expect(ok.body.security).toEqual({ inactivityMinutes: 60, withdrawalApprovalAbovePaise: 100_000_00, otpEveryLogin: true });
    });

    it('the inactivity setting signs idle staff out at once (15 minutes)', async () => {
      const cashier = await createStaff(t.db, ref, { role: 'CASHIER' });
      const cookie = await signIn(t, cashier.username);
      await patch({ security: { inactivityMinutes: 15, withdrawalApprovalAbovePaise: 50_000_00, otpEveryLogin: true } }).expect(200);
      t.clock.advance(14 * 60_000);
      await t.request().get('/api/v1/auth/me').set('Cookie', cookie).expect(200);
      t.clock.advance(16 * 60_000);
      await t.request().get('/api/v1/auth/me').set('Cookie', cookie).expect(401);
    });

    it('a longer inactivity setting (60 minutes) keeps idle staff signed in past the old 30', async () => {
      const cashier = await createStaff(t.db, ref, { role: 'CASHIER' });
      const cookie = await signIn(t, cashier.username);
      await patch({ security: { inactivityMinutes: 60, withdrawalApprovalAbovePaise: 50_000_00, otpEveryLogin: true } }).expect(200);
      t.clock.advance(45 * 60_000);
      await t.request().get('/api/v1/auth/me').set('Cookie', cookie).expect(200);
      t.clock.advance(61 * 60_000);
      await t.request().get('/api/v1/auth/me').set('Cookie', cookie).expect(401);
    });

    it('the collection target drives the dashboard chart footer', async () => {
      await patch({ targets: { collectionTargetBp: 9000 } }).expect(200);
      const flows = await t.request().get('/api/v1/dashboard/flows?range=6m').set('Cookie', adminCookie).expect(200);
      expect(flows.body.totals.efficiencyTargetPct).toBe(90);
      const bad = await patch({ targets: { collectionTargetBp: 4000 } }).expect(400);
      expect(bad.body.fieldErrors).toEqual({ 'targets.collectionTargetBp': 'Between 50% and 100%' });
    });

    it('audits only the sections that changed', async () => {
      await patch({ fees: fees(), targets: { collectionTargetBp: 9200 } }).expect(200);
      const a = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'settings.society.updated'), eq(auditLog.actorId, admin.id)));
      expect(a).toHaveLength(1);
      expect(a[0].before).toEqual({ targets: { collectionTargetBp: 9500 } });
      expect(a[0].after).toEqual({ targets: { collectionTargetBp: 9200 } });
    });
  });
});
