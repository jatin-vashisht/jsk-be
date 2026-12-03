import { eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { members } from '../src/modules/members/members.schema';
import { staffPermissionOverrides } from '../src/modules/staff/staff.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { createStaff, signIn } from './helpers/staff';

/** Members list (PRD §5.5): stat cards, filters, loan and deposit columns, CSV export. */
const URL = '/api/v1/members';

describe('Members list', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let cookie: string;

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    const cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    cookie = await signIn(t, cashier.username);

    const f = factories(t.db, ref);
    // 1001 Ramesh: active, an active loan with one EMI overdue, savings + CD + shares
    const ramesh = await f.member({ name: 'Ramesh Kumar Gupta', joinedOn: '2019-03-14' });
    await t.db.update(members).set({ mobile: '9811023456', membershipType: 'ordinary' }).where(eq(members.id, ramesh.id));
    await f.account(ramesh.id, { product: 'SB', balance: 45_000 });
    await f.account(ramesh.id, { product: 'CD', balance: 30_000 });
    await f.account(ramesh.id, { product: 'SHARE', balance: 2_000 });
    await f.loan(ramesh.id, { principal: 100_000, months: 12, issuedOn: '2026-06-01', firstDue: '2026-07-10', paidCount: 3 }); // Oct + Nov 10 unpaid
    await f.loan(ramesh.id, { principal: 20_000, status: 'closed' });
    // 1002 Sunita: active, nominal, no loans
    const sunita = await f.member({ name: 'Sunita Devi', joinedOn: '2021-08-02' });
    await t.db.update(members).set({ membershipType: 'nominal' }).where(eq(members.id, sunita.id));
    await f.account(sunita.id, { product: 'SB', balance: 38_500 });
    // 1003 Sanjay: registered today, pending approval and KYC
    await f.member({ name: 'Sanjay Kumar Sharma', joinedOn: '2026-11-12', status: 'pending_approval', kyc: 'pending' });
    // 1004 Harpreet: active, re-KYC due, joined 20 days ago
    await f.member({ name: 'Harpreet Kaur', joinedOn: '2026-10-23', kyc: 'rekyc_due' });
    // 1005 Naresh: dormant
    await f.member({ name: 'Naresh Bansal', joinedOn: '2018-09-11', status: 'dormant' });
    // 1006 Old: deactivated (not in "All")
    await f.member({ name: 'Old Member', joinedOn: '2016-01-01', status: 'deactivated', deactivatedOn: '2026-10-01' });
  });

  const list = (query = '', c = cookie) => t.request().get(`${URL}${query}`).set('Cookie', c).expect(200);
  const names = (body: { items: { fullName: string }[] }) => body.items.map((m) => m.fullName);

  it('shows current members (not deactivated or rejected), newest first, with loan and deposit columns', async () => {
    const { body } = await list();
    expect(body.total).toBe(5);
    expect(names(body)).toEqual(['Sanjay Kumar Sharma', 'Harpreet Kaur', 'Sunita Devi', 'Ramesh Kumar Gupta', 'Naresh Bansal']);
    const ramesh = body.items.find((m: { fullName: string }) => m.fullName === 'Ramesh Kumar Gupta');
    expect(ramesh).toMatchObject({
      memberNo: 'JSV-M-1001',
      mobile: '9811023456',
      joinedOn: '2019-03-14',
      isNew: false,
      membershipType: 'ordinary',
      kycStatus: 'verified',
      status: 'active',
      loans: { active: 1, closed: 1, overdueEmis: 2 },
      depositsPaise: 75_000_00, // savings + compulsory, not share capital
    });
    expect(ramesh.loans.outstandingPaise).toBeGreaterThan(0);
    expect(ramesh.loans.overduePaise).toBeGreaterThan(0);
    expect(body.items[0]).toMatchObject({ fullName: 'Sanjay Kumar Sharma', isNew: true, status: 'pending_approval', kycStatus: 'pending', loans: { active: 0, closed: 0, overdueEmis: 0, outstandingPaise: 0, overduePaise: 0 }, depositsPaise: 0 });
  });

  it('filters by status, KYC, membership, joining date and loans', async () => {
    expect(names((await list('?status=active')).body)).toEqual(['Harpreet Kaur', 'Sunita Devi', 'Ramesh Kumar Gupta']);
    expect(names((await list('?status=pending_approval')).body)).toEqual(['Sanjay Kumar Sharma']);
    expect(names((await list('?status=dormant')).body)).toEqual(['Naresh Bansal']);
    expect(names((await list('?status=deactivated')).body)).toEqual(['Old Member']);
    expect(names((await list('?kyc=rekyc_due')).body)).toEqual(['Harpreet Kaur']);
    expect(names((await list('?kyc=pending')).body)).toEqual(['Sanjay Kumar Sharma']);
    expect(names((await list('?membership=nominal')).body)).toEqual(['Sunita Devi']);
    expect(names((await list('?joined=30d')).body)).toEqual(['Sanjay Kumar Sharma', 'Harpreet Kaur']);
    expect(names((await list('?joined=12m')).body)).toEqual(['Sanjay Kumar Sharma', 'Harpreet Kaur']);
    expect(names((await list('?joined=over_1y')).body)).toEqual(['Sunita Devi', 'Ramesh Kumar Gupta', 'Naresh Bansal']);
    expect(names((await list('?loans=active')).body)).toEqual(['Ramesh Kumar Gupta']);
    expect(names((await list('?loans=overdue')).body)).toEqual(['Ramesh Kumar Gupta']);
    expect(names((await list('?loans=none')).body)).toEqual(['Sanjay Kumar Sharma', 'Harpreet Kaur', 'Sunita Devi', 'Naresh Bansal']);
    // The "Pending KYC / approval" card: the same people its count (stats.needsAction) is made of.
    expect(names((await list('?status=needs_action')).body)).toEqual(['Sanjay Kumar Sharma', 'Harpreet Kaur']);
    expect(names((await list('?status=active&membership=ordinary&joined=over_1y')).body)).toEqual(['Ramesh Kumar Gupta']);
  });

  it('searches by name, member ID or mobile', async () => {
    expect(names((await list('?q=sunita')).body)).toEqual(['Sunita Devi']);
    expect(names((await list('?q=jsv-m-1005')).body)).toEqual(['Naresh Bansal']);
    expect(names((await list('?q=1005')).body)).toEqual(['Naresh Bansal']);
    expect(names((await list('?q=98110234')).body)).toEqual(['Ramesh Kumar Gupta']);
    expect(names((await list('?q=100%25')).body)).toEqual([]); // "100%" is literal text, not a wildcard
  });

  it('pages the results', async () => {
    const p1 = await list('?pageSize=10&page=1');
    expect(p1.body).toMatchObject({ page: 1, pageSize: 10, total: 5 });
    const p2 = await list('?pageSize=10&page=2');
    expect(p2.body.items).toEqual([]);
    const bad = await t.request().get(`${URL}?pageSize=7&status=closed`).set('Cookie', cookie).expect(400);
    expect(Object.keys(bad.body.fieldErrors)).toEqual(['status', 'pageSize']);
  });

  it('stat cards: all (+ joined this month), active (% of all), needs staff action, dormant', async () => {
    const { body } = await t.request().get(`${URL}/stats`).set('Cookie', cookie).expect(200);
    expect(body).toEqual({ all: 5, joinedThisMonth: 1, active: 3, activePct: 60, needsAction: 2, dormant: 1 });
  });

  it('stats on an empty register', async () => {
    ref = await resetDb(t.db);
    const s = await createStaff(t.db, ref, { role: 'CASHIER', username: 'solo' });
    const { body } = await t.request().get(`${URL}/stats`).set('Cookie', await signIn(t, s.username)).expect(200);
    expect(body).toEqual({ all: 0, joinedThisMonth: 0, active: 0, activePct: 0, needsAction: 0, dormant: 0 });
  });

  it('exports the filtered list as CSV', async () => {
    const res = await t.request().get(`${URL}/export.csv?status=active`).set('Cookie', cookie).expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    const lines = res.text.trim().split('\n');
    expect(lines[0]).toBe('Member ID,Name,Mobile,Membership,Status,KYC,Joined on,Active loans,Outstanding (₹),Overdue EMIs,Deposits (₹),Branch');
    expect(lines).toHaveLength(4);
    expect(lines.find((l) => l.startsWith('JSV-M-1002'))).toBe('JSV-M-1002,Sunita Devi,9810000002,Nominal,Active,Verified,2021-08-02,0,0,0,38500,"Head Office, Badli"');
  });

  it('every role can view the register (members.view); without it the list is refused', async () => {
    await t.request().get(URL).expect(401);
    const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
    await list('', await signIn(t, de.username));
    const ra = await createStaff(t.db, ref, { role: 'RECOVERY_AGENT' });
    await t.db.insert(staffPermissionOverrides).values({ staffId: ra.id, permissionKey: 'members.view', effect: 'revoke' });
    await t.request().get(URL).set('Cookie', await signIn(t, ra.username)).expect(403);
  });
});
