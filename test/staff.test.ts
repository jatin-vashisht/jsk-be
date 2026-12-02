import { eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { auditLog } from '../src/modules/audit/audit.schema';
import { sessions } from '../src/modules/auth/auth.schema';
import { societySettings } from '../src/modules/settings/settings.schema';
import { staff, staffCredentials, staffPermissionOverrides } from '../src/modules/staff/staff.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Staff module (PRD §5.29–5.31): list, stats, add (with drafts), profile, edit, disable/enable, reset password. */
const S = '/api/v1/staff';
const MAILPIT = `http://localhost:${process.env.MAILPIT_UI_PORT ?? 8025}/api/v1`;

describe('Staff', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: TestStaff;
  let bm: TestStaff;
  let cashier: TestStaff;
  let adminCookie: string;

  const valid = () => ({
    fullName: 'Rohit Mehra',
    fatherName: 'Sushil Mehra',
    dateOfBirth: '1992-03-12',
    gender: 'male',
    mobile: '9873321450',
    email: 'rohit.mehra@jsk.test',
    aadhaar: '345678901234',
    pan: 'ABCPM1234K',
    address: 'H.No. 5, Rohini, Delhi – 110085',
    role: 'CASHIER',
    branchId: ref.branches.HO,
    reportsToStaffId: bm.id,
    joiningDate: '2026-11-15',
    employmentType: 'probation',
    username: 'rohit.m',
    loginHours: 'tue_sun_10_19',
    officeNetworkOnly: false,
    dailyLimitPaise: 100_000_00,
    maxSinglePaise: 50_000_00,
    limitCounts: { deposits: true, withdrawals: true, emis: true, fees: true, transfers: false },
    canRequestMore: true,
    counterLabel: 'Counter 3',
  });

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    bm = await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s' });
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k', counterLabel: 'Counter 1' });
    adminCookie = await signIn(t, 'krishna.v');
  });

  const api = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, cookie = adminCookie) => t.request()[method](`${S}${path}`).set('Cookie', cookie);
  const create = (body: object = valid()) => api('post', '').send(body);

  describe('access', () => {
    it('every staff endpoint is for the super admin only', async () => {
      const bmCookie = await signIn(t, 'priya.s');
      const cashierCookie = await signIn(t, 'meena.k');
      for (const cookie of [bmCookie, cashierCookie]) {
        await api('get', '', cookie).expect(403);
        await api('get', '/stats', cookie).expect(403);
        await api('get', '/form-options', cookie).expect(403);
        await api('post', '', cookie).send(valid()).expect(403);
        await api('get', `/${cashier.staffNo}`, cookie).expect(403);
      }
      await t.request().get(S).expect(401);
    });
  });

  describe('GET /form-options — what the Add staff form needs', () => {
    it('next staff ID, seats, the 6 roles with default permissions and limits, branches, managers, login hours', async () => {
      const res = await api('get', '/form-options').expect(200);
      expect(res.body.nextStaffNo).toBe('STF-' + String(Math.max(...[admin, bm, cashier].map((s) => Number(s.staffNo.slice(4)))) + 1).padStart(3, '0'));
      expect(res.body.seats).toEqual({ used: 3, limit: 15 });
      expect(res.body.roles.map((r: { code: string }) => r.code)).toEqual(['BRANCH_MANAGER', 'CASHIER', 'ACCOUNTANT', 'LOAN_OFFICER', 'RECOVERY_AGENT', 'DATA_ENTRY']);
      const cashierRole = res.body.roles.find((r: { code: string }) => r.code === 'CASHIER');
      expect(cashierRole).toMatchObject({ name: 'Cashier', defaultLimit: { dailyPaise: 100_000_00, maxSinglePaise: 50_000_00 } });
      expect(cashierRole.permissions.withdrawals).toEqual({ view: true, create: true, edit: false, approve: false });
      expect(res.body.branches.map((b: { name: string }) => b.name)).toEqual(['Head Office, Badli', 'Badli Branch', 'Field · North zone', 'Field · South zone']);
      expect(res.body.reportsTo.map((s: { staffNo: string }) => s.staffNo).sort()).toEqual([admin.staffNo, bm.staffNo].sort());
      expect(res.body.loginHours).toEqual([
        { value: 'tue_sun_10_19', label: '10:00 AM – 7:00 PM · Tue–Sun' },
        { value: 'mon_sat_9_18', label: '9:00 AM – 6:00 PM · Mon–Sat' },
        { value: 'all_days_8_20', label: '8:00 AM – 8:00 PM · all days (field staff)' },
      ]);
    });
  });

  describe('POST / — add staff member', () => {
    it('creates the account with a temporary password, emails it, and audits it (no Aadhaar in the audit)', async () => {
      await fetch(`${MAILPIT}/messages`, { method: 'DELETE' });
      const res = await create().expect(201);
      expect(res.body.temporaryPassword).toMatch(/^[A-Za-z2-9]{10}$/);
      expect(res.body).toMatchObject({ sentTo: 'r•••@jsk.test', emailSent: true });
      expect(res.body.staff).toMatchObject({
        staffNo: expect.stringMatching(/^STF-\d{3}$/),
        username: 'rohit.m',
        fullName: 'Rohit Mehra',
        role: { code: 'CASHIER', name: 'Cashier' },
        branch: { name: 'Head Office, Badli' },
        reportsTo: { staffNo: bm.staffNo },
        aadhaarMasked: 'XXXX XXXX 1234',
        pan: 'ABCPM1234K',
        status: 'active',
        loginHours: { value: 'tue_sun_10_19', label: '10:00 AM – 7:00 PM · Tue–Sun' },
        twoStepLogin: true,
        limitProfile: { suggestedDailyPaise: 100_000_00, maxSinglePaise: 50_000_00, canRequestMore: true },
        security: { mustChangePassword: true },
      });
      expect(JSON.stringify(res.body)).not.toContain('345678901234');

      const [row] = await t.db.select().from(staff).where(eq(staff.username, 'rohit.m'));
      expect(row.aadhaarEnc).toMatch(/^v1:/);
      expect(row.aadhaarLast4).toBe('1234');
      const [creds] = await t.db.select().from(staffCredentials).where(eq(staffCredentials.staffId, row.id));
      expect(creds.mustChange).toBe(true);
      expect(creds.tempPasswordExpiresAt?.toISOString()).toBe(new Date('2026-11-15T12:00:00+05:30').toISOString());

      const mail = (await (await fetch(`${MAILPIT}/messages`)).json()) as { messages: { Subject: string; To: { Address: string }[] }[] };
      expect(mail.messages.find((m) => m.To[0].Address === 'rohit.mehra@jsk.test')?.Subject).toMatch(/staff account/i);

      const audits = await t.db.select().from(auditLog).where(eq(auditLog.action, 'staff.created'));
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ actorId: admin.id, recordType: 'staff', recordId: row.staffNo });
      expect(JSON.stringify(audits[0].after)).not.toContain('345678901234');
    });

    it('the new staff member signs in with the temporary password and must change it first', async () => {
      const { temporaryPassword } = (await create().expect(201)).body;
      const cookie = await signIn(t, 'rohit.m', temporaryPassword);
      const me = await t.request().get('/api/v1/auth/me').set('Cookie', cookie).expect(200);
      expect(me.body.mustChangePassword).toBe(true);
      const blocked = await t.request().get('/api/v1/dashboard/my-counter').set('Cookie', cookie).expect(403);
      expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
      await t.request().post('/api/v1/auth/password/change').set('Cookie', cookie).send({ current: temporaryPassword, next: 'NewPass123', confirm: 'NewPass123' }).expect(200);
      await t.request().get('/api/v1/dashboard/my-counter').set('Cookie', cookie).expect(200);
    });

    it('stores only the permission changes made on the grid (overrides vs the role defaults)', async () => {
      const body = valid();
      const perms = (await api('get', '/form-options').expect(200)).body.roles.find((r: { code: string }) => r.code === 'CASHIER').permissions;
      perms.reports.create = true;
      perms.withdrawals.create = false;
      const res = await create({ ...body, permissions: perms }).expect(201);
      const id = res.body.staff.id;
      const overrides = await t.db.select().from(staffPermissionOverrides).where(eq(staffPermissionOverrides.staffId, id));
      expect(overrides.map((o) => `${o.effect}:${o.permissionKey}`).sort()).toEqual(['grant:reports.create', 'revoke:withdrawals.create']);
      expect(res.body.staff.permissions.reports.create).toBe(true);
      expect(res.body.staff.permissions.withdrawals.create).toBe(false);
    });

    it('validates every field with the same messages as the frontend form', async () => {
      const res = await create({ ...valid(), fullName: 'Ro', mobile: '5123456789', aadhaar: '012345678901', pan: 'abc', username: 'Rohit M', email: 'nope', address: 'short' }).expect(400);
      expect(res.body.fieldErrors).toMatchObject({
        fullName: 'Enter the full name as on Aadhaar',
        mobile: 'Enter a 10-digit mobile starting with 6–9',
        aadhaar: "Aadhaar is 12 digits and can't start with 0 or 1",
        pan: 'PAN looks like ABCDE1234F',
        username: '3–20 lowercase letters, digits, dot or underscore',
        email: 'Enter a valid email',
        address: 'Enter the full address',
      });
    });

    it('requires an email (login and approval OTPs are emailed — decision D7)', async () => {
      const { email: _e, ...noEmail } = valid();
      expect((await create(noEmail).expect(400)).body.fieldErrors.email).toBeDefined();
    });

    it('PAN is optional', async () => {
      const res = await create({ ...valid(), pan: '' }).expect(201);
      expect(res.body.staff.pan).toBeNull();
    });

    it('staff must be at least 18 on the business date', async () => {
      const res = await create({ ...valid(), dateOfBirth: '2008-11-13' }).expect(400);
      expect(res.body.fieldErrors).toEqual({ dateOfBirth: 'Staff must be at least 18' });
      await create({ ...valid(), dateOfBirth: '2008-11-12' }).expect(201);
    });

    it('daily limit rules: required for cash roles, largest entry ≤ daily limit, none for Data Entry', async () => {
      expect((await create({ ...valid(), dailyLimitPaise: 0 }).expect(400)).body.fieldErrors).toEqual({ dailyLimitPaise: 'Set a suggested daily limit' });
      expect((await create({ ...valid(), maxSinglePaise: 200_000_00 }).expect(400)).body.fieldErrors).toEqual({ maxSinglePaise: "Can't be more than the daily limit" });
      const de = await create({ ...valid(), role: 'DATA_ENTRY', dailyLimitPaise: 50_000_00, maxSinglePaise: 10_000_00 }).expect(201);
      expect(de.body.staff.limitProfile).toMatchObject({ suggestedDailyPaise: 0, maxSinglePaise: 0, canRequestMore: false, counts: null });
      expect(de.body.staff.capabilities).not.toContain('cash.post');
    });

    it('cannot create a second super admin', async () => {
      expect((await create({ ...valid(), role: 'SUPER_ADMIN' }).expect(400)).body.fieldErrors.role).toBeDefined();
    });

    it('rejects a taken username or email', async () => {
      const u = await create({ ...valid(), username: 'meena.k' }).expect(409);
      expect(u.body.fieldErrors).toEqual({ username: 'This username is already taken' });
      const e = await create({ ...valid(), email: 'MEENA.K@jsk.test' }).expect(409);
      expect(e.body.fieldErrors).toEqual({ email: 'Another staff member already uses this email' });
    });

    it('reports-to must be the super admin or an active branch manager; the branch must exist', async () => {
      expect((await create({ ...valid(), reportsToStaffId: cashier.id }).expect(400)).body.fieldErrors).toEqual({ reportsToStaffId: 'Select who they report to' });
      expect((await create({ ...valid(), branchId: '018f0000-0000-7000-8000-000000000000' }).expect(400)).body.fieldErrors).toEqual({ branchId: 'Select the branch' });
    });

    it('stops at the plan’s staff seat limit (disabled accounts still use a seat)', async () => {
      await t.db.update(societySettings).set({ staffSeatLimit: 4 });
      await create().expect(201);
      const full = await create({ ...valid(), username: 'second.one', email: 'second@jsk.test' }).expect(409);
      expect(full.body).toMatchObject({ code: 'SEAT_LIMIT_REACHED', details: { used: 4, limit: 4 } });
    });

    it('creating from a draft removes the draft', async () => {
      const d = await api('post', '/drafts').send({ data: { fullName: 'Rohit Mehra' } }).expect(201);
      await create({ ...valid(), draftId: d.body.id }).expect(201);
      await api('get', `/drafts/${d.body.id}`).expect(404);
    });
  });

  describe('drafts ("Save draft")', () => {
    it('saves, lists, reads, updates and deletes; never keeps the Aadhaar number', async () => {
      const d = await api('post', '/drafts').send({ data: { fullName: 'Half Done', role: 'CASHIER', aadhaar: '345678901234' } }).expect(201);
      const list = await api('get', '/drafts').expect(200);
      expect(list.body.items).toEqual([expect.objectContaining({ id: d.body.id, fullName: 'Half Done', role: 'CASHIER', createdBy: expect.any(String) })]);
      const one = await api('get', `/drafts/${d.body.id}`).expect(200);
      expect(one.body.data).toEqual({ fullName: 'Half Done', role: 'CASHIER' });
      await api('put', `/drafts/${d.body.id}`).send({ data: { fullName: 'Now Complete' } }).expect(200);
      expect((await api('get', `/drafts/${d.body.id}`).expect(200)).body.data.fullName).toBe('Now Complete');
      await api('delete', `/drafts/${d.body.id}`).expect(204);
      await api('get', `/drafts/${d.body.id}`).expect(404);
    });

    it('rejects oversized drafts', async () => {
      await api('post', '/drafts').send({ data: { notes: 'x'.repeat(20_000) } }).expect(400);
    });
  });

  describe('GET / and /stats — the Staff list', () => {
    beforeEach(async () => {
      await createStaff(t.db, ref, { role: 'CASHIER', username: 'rahul.s', branch: 'BADLI' });
      await createStaff(t.db, ref, { role: 'RECOVERY_AGENT', username: 'sandeep.r', branch: 'FN' });
      await createStaff(t.db, ref, { role: 'CASHIER', username: 'ramesh.c', branch: 'BADLI', status: 'disabled' });
    });

    it('lists everyone ordered by staff ID with role, branch and status', async () => {
      const res = await api('get', '').expect(200);
      expect(res.body.total).toBe(6);
      expect(res.body.items.map((s: { username: string }) => s.username)).toEqual(['krishna.v', 'priya.s', 'meena.k', 'rahul.s', 'sandeep.r', 'ramesh.c']);
      expect(res.body.items[2]).toMatchObject({ staffNo: cashier.staffNo, fullName: cashier.fullName, role: { code: 'CASHIER', name: 'Cashier' }, branch: { name: 'Head Office, Badli' }, status: 'active', counterLabel: 'Counter 1' });
    });

    it('filters by tab, role, branch and search (name, staff ID or username)', async () => {
      const names = async (q: string) => (await api('get', `?${q}`).expect(200)).body.items.map((s: { username: string }) => s.username);
      expect(await names('tab=disabled')).toEqual(['ramesh.c']);
      expect(await names('tab=active&role=CASHIER')).toEqual(['meena.k', 'rahul.s']);
      expect(await names(`branchId=${ref.branches.BADLI}`)).toEqual(['rahul.s', 'ramesh.c']);
      expect(await names('q=sandeep')).toEqual(['sandeep.r']);
      expect(await names(`q=${cashier.staffNo.toLowerCase()}`)).toEqual(['meena.k']);
    });

    it('paginates', async () => {
      const p1 = await api('get', '?pageSize=10&page=1').expect(200);
      expect(p1.body).toMatchObject({ total: 6, page: 1, pageSize: 10 });
      const p2 = await api('get', '?pageSize=10&page=2').expect(200);
      expect(p2.body.items).toEqual([]);
      await api('get', '?pageSize=7').expect(400);
    });

    it('marks who signed in today and when', async () => {
      await signIn(t, 'meena.k');
      const res = await api('get', '?role=CASHIER').expect(200);
      const meena = res.body.items.find((s: { username: string }) => s.username === 'meena.k');
      expect(meena).toMatchObject({ signedInToday: true, lastSignInAt: expect.any(String) });
      expect(res.body.items.find((s: { username: string }) => s.username === 'rahul.s').signedInToday).toBe(false);
    });

    it('stats: totals, seats, and first sign-in today', async () => {
      t.clock.set('2026-11-12T09:05:00+05:30');
      await signIn(t, 'meena.k');
      await api('post', '/drafts').send({ data: { fullName: 'Draft' } }).expect(201);
      const res = await api('get', '/stats').expect(200);
      expect(res.body).toEqual({
        total: 6,
        active: 5,
        disabled: 1,
        drafts: 1,
        seats: { used: 6, limit: 15 },
        signedInToday: { count: 2, firstAt: new Date('2026-11-12T09:05:00+05:30').toISOString(), firstBy: cashier.fullName },
      });
    });

    it('exports the filtered list as CSV', async () => {
      const res = await api('get', '/export.csv?role=CASHIER').expect(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      const lines = res.text.trim().split('\n');
      expect(lines[0]).toBe('Staff ID,Name,Username,Role,Branch,Mobile,Email,Status');
      expect(lines).toHaveLength(4);
    });
  });

  describe('GET /:staffNo — profile', () => {
    it('returns the full profile with masked Aadhaar and effective permissions', async () => {
      const created = (await create().expect(201)).body.staff;
      const res = await api('get', `/${created.staffNo}`).expect(200);
      expect(res.body).toMatchObject({ staffNo: created.staffNo, aadhaarMasked: 'XXXX XXXX 1234', dateOfBirth: '1992-03-12', gender: 'male', employmentType: 'probation', joiningDate: '2026-11-15' });
      expect(res.body).not.toHaveProperty('aadhaarEnc');
      expect(res.body.permissions.members).toEqual({ view: true, create: true, edit: false, approve: false });
      expect(res.body.capabilities).toContain('cash.post');
    });

    it('404 for an unknown staff ID', async () => {
      const res = await api('get', '/STF-999').expect(404);
      expect(res.body.code).toBe('NOT_FOUND');
    });
  });

  describe('PATCH /:staffNo — edit', () => {
    it('updates details and records before/after in the audit log', async () => {
      const res = await api('patch', `/${cashier.staffNo}`).send({ mobile: '9811099999', branchId: ref.branches.BADLI, counterLabel: 'Counter 4' }).expect(200);
      expect(res.body).toMatchObject({ mobile: '9811099999', branch: { name: 'Badli Branch' }, counterLabel: 'Counter 4' });
      const [a] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'staff.updated'));
      expect(a.before).toMatchObject({ mobile: cashier.mobile });
      expect(a.after).toMatchObject({ mobile: '9811099999' });
    });

    it('changing the role resets permissions to the new role’s defaults unless a grid is sent', async () => {
      await t.db.insert(staffPermissionOverrides).values({ staffId: cashier.id, permissionKey: 'reports.create', effect: 'grant' });
      const res = await api('patch', `/${cashier.staffNo}`).send({ role: 'ACCOUNTANT' }).expect(200);
      expect(res.body.role.code).toBe('ACCOUNTANT');
      expect(res.body.permissions.deposits).toEqual({ view: true, create: true, edit: true, approve: false });
      expect(await t.db.select().from(staffPermissionOverrides).where(eq(staffPermissionOverrides.staffId, cashier.id))).toEqual([]);
    });

    it('cannot change the super admin’s role or make anyone super admin', async () => {
      await api('patch', `/${admin.staffNo}`).send({ role: 'CASHIER' }).expect(409);
      expect((await api('patch', `/${cashier.staffNo}`).send({ role: 'SUPER_ADMIN' }).expect(400)).body.fieldErrors.role).toBeDefined();
    });

    it('validates edited fields', async () => {
      expect((await api('patch', `/${cashier.staffNo}`).send({ mobile: '123' }).expect(400)).body.fieldErrors.mobile).toBeDefined();
      expect((await api('patch', `/${cashier.staffNo}`).send({ email: bm.email }).expect(409)).body.fieldErrors.email).toBeDefined();
    });
  });

  describe('disable / enable', () => {
    it('disabling signs the person out everywhere and blocks sign-in; enabling restores access', async () => {
      const cashierCookie = await signIn(t, 'meena.k');
      const res = await api('post', `/${cashier.staffNo}/disable`).send({ reason: 'Left the society' }).expect(200);
      expect(res.body).toMatchObject({ status: 'disabled', disabledReason: 'Left the society' });
      await t.request().get('/api/v1/auth/me').set('Cookie', cashierCookie).expect(401);
      const live = await t.db.select().from(sessions).where(eq(sessions.subjectId, cashier.id));
      expect(live.every((s) => s.revokedAt)).toBe(true);

      await api('post', `/${cashier.staffNo}/enable`).expect(200);
      await signIn(t, 'meena.k');
    });

    it('needs a reason; cannot disable yourself or the super admin; no double disable/enable', async () => {
      await api('post', `/${cashier.staffNo}/disable`).send({}).expect(400);
      expect((await api('post', `/${admin.staffNo}/disable`).send({ reason: 'test it' }).expect(409)).body.code).toBe('CANNOT_DISABLE_SUPER_ADMIN');
      await api('post', `/${cashier.staffNo}/disable`).send({ reason: 'On leave' }).expect(200);
      expect((await api('post', `/${cashier.staffNo}/disable`).send({ reason: 'On leave' }).expect(409)).body.code).toBe('ALREADY_DISABLED');
      await api('post', `/${cashier.staffNo}/enable`).expect(200);
      expect((await api('post', `/${cashier.staffNo}/enable`).expect(409)).body.code).toBe('NOT_DISABLED');
    });
  });

  describe('reset password', () => {
    it('issues a new temporary password, unlocks the account and signs out old sessions', async () => {
      const oldCookie = await signIn(t, 'meena.k');
      await t.db.update(staffCredentials).set({ failedCount: 3, lockedUntil: new Date('2026-11-12T13:00:00+05:30') }).where(eq(staffCredentials.staffId, cashier.id));
      const res = await api('post', `/${cashier.staffNo}/reset-password`).expect(200);
      expect(res.body).toMatchObject({ temporaryPassword: expect.any(String), sentTo: 'm•••@jsk.test', expiresAt: new Date('2026-11-15T12:00:00+05:30').toISOString() });
      await t.request().get('/api/v1/auth/me').set('Cookie', oldCookie).expect(401);
      const cookie = await signIn(t, 'meena.k', res.body.temporaryPassword);
      expect((await t.request().get('/api/v1/auth/me').set('Cookie', cookie).expect(200)).body.mustChangePassword).toBe(true);
    });

    it('the super admin changes their own password in Settings instead', async () => {
      expect((await api('post', `/${admin.staffNo}/reset-password`).expect(409)).body.code).toBe('USE_CHANGE_PASSWORD');
    });

    it('a temporary password stops working after 72 hours', async () => {
      const { temporaryPassword } = (await api('post', `/${cashier.staffNo}/reset-password`).expect(200)).body;
      t.clock.advance(72 * 3_600_000 + 1000);
      const res = await t.request().post('/api/v1/auth/staff/login').send({ login: 'meena.k', password: temporaryPassword }).expect(401);
      expect(res.body.code).toBe('TEMP_PASSWORD_EXPIRED');
    });
  });

  describe('more edits and edge cases', () => {
    it('re-KYC: a new Aadhaar replaces the old one (audit shows only masked numbers); PAN can be cleared', async () => {
      const created = (await create().expect(201)).body.staff;
      const res = await api('patch', `/${created.staffNo}`).send({ aadhaar: '456789012345', pan: '' }).expect(200);
      expect(res.body).toMatchObject({ aadhaarMasked: 'XXXX XXXX 2345', pan: null });
      const [a] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'staff.updated'));
      expect(a.before).toMatchObject({ aadhaar: 'XXXX XXXX 1234', pan: 'set' });
      expect(a.after).toMatchObject({ aadhaar: 'XXXX XXXX 2345', pan: null });
      expect(JSON.stringify([a.before, a.after])).not.toMatch(/456789012345|345678901234|ABCPM1234K/);
    });

    it('editing the permission grid alone stores the new overrides', async () => {
      const perms = (await api('get', `/${cashier.staffNo}`).expect(200)).body.permissions;
      perms.loans.create = true;
      const res = await api('patch', `/${cashier.staffNo}`).send({ permissions: perms }).expect(200);
      expect(res.body.overrides).toEqual([{ permissionKey: 'loans.create', effect: 'grant' }]);
    });

    it('limits on edit follow the same rules; moving to Data Entry clears the limit', async () => {
      await api('patch', `/${cashier.staffNo}`).send({ dailyLimitPaise: 100_000_00, maxSinglePaise: 50_000_00 }).expect(200);
      expect((await api('patch', `/${cashier.staffNo}`).send({ maxSinglePaise: 150_000_00 }).expect(400)).body.fieldErrors).toEqual({ maxSinglePaise: "Can't be more than the daily limit" });
      const de = await api('patch', `/${cashier.staffNo}`).send({ role: 'DATA_ENTRY' }).expect(200);
      expect(de.body.limitProfile).toMatchObject({ suggestedDailyPaise: 0, maxSinglePaise: 0, counts: null });
      const back = await api('patch', `/${cashier.staffNo}`).send({ role: 'CASHIER' }).expect(200);
      expect(back.body.limitProfile).toMatchObject({ suggestedDailyPaise: 100_000_00, maxSinglePaise: 50_000_00 }); // role default
    });

    it('a manager cannot report to themselves; under-18 date of birth is refused on edit too', async () => {
      expect((await api('patch', `/${bm.staffNo}`).send({ reportsToStaffId: bm.id }).expect(400)).body.fieldErrors).toEqual({ reportsToStaffId: 'Select who they report to' });
      expect((await api('patch', `/${cashier.staffNo}`).send({ dateOfBirth: '2010-01-01' }).expect(400)).body.fieldErrors).toEqual({ dateOfBirth: 'Staff must be at least 18' });
    });

    it('still creates the account when the email server is down (and says the email was not sent)', async () => {
      const saved = process.env.SMTP_PORT;
      process.env.SMTP_PORT = '1'; // nothing listens there
      const t2 = await createTestApp({ now: '2026-11-12T12:00:00+05:30' });
      try {
        const cookie = await signIn(t2, 'krishna.v');
        const res = await t2.request().post(S).set('Cookie', cookie).send(valid()).expect(201);
        expect(res.body).toMatchObject({ emailSent: false, temporaryPassword: expect.any(String) });
      } finally {
        process.env.SMTP_PORT = saved;
        await t2.close();
      }
    });

    it('drafts that do not exist → 404 (including malformed ids)', async () => {
      for (const id of ['018f0000-0000-7000-8000-000000000000', 'not-a-uuid']) {
        await api('get', `/drafts/${id}`).expect(404);
        await api('put', `/drafts/${id}`).send({ data: {} }).expect(404);
        await api('delete', `/drafts/${id}`).expect(404);
      }
    });

    it('search treats % and _ literally', async () => {
      expect((await api('get', `?q=${encodeURIComponent('%_')}`).expect(200)).body.items).toEqual([]);
    });

    it('login activity marks sessions that timed out', async () => {
      await signIn(t, 'meena.k');
      t.clock.advance(31 * 60_000);
      const res = await api('get', `/${cashier.staffNo}/login-activity`, await signIn(t, 'krishna.v')).expect(200);
      expect(res.body.items[0]).toMatchObject({ active: false, endReason: 'expired', endedAt: expect.any(String), device: { label: 'Unknown device' } });
    });

    it('rejects a malformed date on the transactions tab', async () => {
      await api('get', `/${cashier.staffNo}/transactions?date=12-11-2026`).expect(400);
    });
  });

  describe('profile tabs', () => {
    it('login activity: sessions newest first with browser and OS', async () => {
      await t.request().post('/api/v1/auth/staff/login').send({ login: 'meena.k', password: 'Secret@123' }).expect(200);
      const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
      const start = await t.request().post('/api/v1/auth/staff/login').set('User-Agent', ua).send({ login: 'meena.k', password: 'Secret@123' }).expect(200);
      await t.request().post('/api/v1/auth/staff/otp/verify').set('User-Agent', ua).send({ challengeId: start.body.challengeId, code: '123456' }).expect(200);
      const res = await api('get', `/${cashier.staffNo}/login-activity`).expect(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0]).toMatchObject({ active: true, device: { browser: 'Chrome', os: 'Windows', label: 'Windows · Chrome' }, startedAt: expect.any(String) });
    });

    it("today's transactions posted by this staff member", async () => {
      const f = factories(t.db, ref);
      const m = await f.member({ name: 'Kavita Rani' });
      const acc = await f.account(m.id, { product: 'RD', balance: 2_000 });
      await f.txn({ type: 'deposit', mode: 'cash', amount: 2_000, at: '2026-11-12T10:15:00+05:30', memberId: m.id, accountId: acc.id, postedBy: cashier.id });
      await f.txn({ type: 'deposit', mode: 'cash', amount: 500, at: '2026-11-11T10:15:00+05:30', memberId: m.id, accountId: acc.id, postedBy: cashier.id });
      const res = await api('get', `/${cashier.staffNo}/transactions`).expect(200);
      expect(res.body).toMatchObject({ date: '2026-11-12', totals: { inPaise: 2_000_00, outPaise: 0, entries: 1 } });
      expect(res.body.items[0]).toMatchObject({ member: { name: 'Kavita Rani' }, typeLabel: 'Deposit · RD', signedAmountPaise: 2_000_00 });
      const yesterday = await api('get', `/${cashier.staffNo}/transactions?date=2026-11-11`).expect(200);
      expect(yesterday.body.totals.entries).toBe(1);
    });
  });
});
