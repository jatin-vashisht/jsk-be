import { staffPermissionOverrides } from '../src/modules/staff/staff.schema';
import type { ReferenceIds } from '../src/db/seed/reference';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories, rs } from './helpers/factories';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

describe('Dashboard edge cases', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let adminCookie: string;
  let cashier: TestStaff;
  let cashierCookie: string;

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T16:00:00+05:30');
    ref = await resetDb(t.db);
    await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'admin.e' });
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'cashier.e' });
    adminCookie = await signIn(t, 'admin.e');
    cashierCookie = await signIn(t, 'cashier.e');
  });
  const get = (path: string, cookie = adminCookie) => t.request().get(`/api/v1/dashboard${path}`).set('Cookie', cookie);

  describe('a brand-new society with no members, loans or money yet', () => {
    it('summary is all zeros and "no comparison" instead of errors or divide-by-zero', async () => {
      const res = await get('/summary').expect(200);
      expect(res.body).toEqual({
        asOf: '2026-11-12',
        members: { total: 0, newThisMonth: 0, changePct: null },
        loans: { outstandingPaise: 0, activeCount: 0, schemeCount: 6, changePct: null },
        deposits: { totalPaise: 0, accountCount: 0, byProduct: [], changePct: null },
        todaysCollection: { amountPaise: 0, receipts: 0, modes: [], changePct: null },
      });
    });

    it('flows, portfolio, transactions and EMIs are empty but well-formed', async () => {
      const flows = await get('/flows').expect(200); // range defaults to 6m
      expect(flows.body.range).toBe('6m');
      expect(flows.body.months).toHaveLength(6);
      expect(flows.body.totals).toEqual({ collectedPaise: 0, previousCollectedPaise: 0, collectedChangePct: null, disbursedPaise: 0, newLoans: 0, efficiencyPct: null, efficiencyTargetPct: 95 });

      const p = await get('/portfolio').expect(200);
      expect(p.body).toMatchObject({ activeLoans: 0, outstandingPaise: 0, atRisk: { loans: 0, outstandingPaise: 0, guarantorsNotNotified: 0 } });
      expect(p.body.buckets.map((b: { count: number }) => b.count)).toEqual([0, 0, 0, 0]);

      expect((await get('/recent-transactions').expect(200)).body).toEqual({ date: '2026-11-12', totals: { entries: 0, amountPaise: 0 }, items: [] });
      expect((await get('/emis-due').expect(200)).body).toEqual({ date: '2026-11-12', count: 0, expectedPaise: 0, items: [] });
    });

    it('the counter dashboard is all zeros', async () => {
      const res = await get('/my-counter', cashierCookie).expect(200);
      expect(res.body).toMatchObject({
        collected: { amountPaise: 0, receipts: 0 },
        paidOut: { amountPaise: 0, entries: 0 },
        emisDue: { count: 0, collected: 0, pending: 0, items: [] },
        kycPending: 0,
        recentEntries: [],
        workLimit: { limitPaise: 0, usedPaise: 0, leftPaise: 0, status: 'not_topped_up', warn: false, request: null },
      });
    });
  });

  describe('dates follow India time, not the server clock', () => {
    it('at 00:30 IST on 1 Dec (still 30 Nov in UTC) "today" is 1 Dec and the month has just started', async () => {
      const f = factories(t.db, ref);
      await f.member({ joinedOn: '2026-11-30' });
      await f.member({ joinedOn: '2026-12-01' });
      const m = await f.member({ joinedOn: '2026-01-01' });
      await f.txn({ type: 'fee', mode: 'cash', amount: 100, at: '2026-11-30T23:50:00+05:30', memberId: m.id });
      await f.txn({ type: 'fee', mode: 'upi', amount: 250, at: '2026-12-01T00:10:00+05:30', memberId: m.id });
      t.clock.set('2026-12-01T00:30:00+05:30');
      await get('/summary').expect(401); // weeks later the old session has expired, as it should
      adminCookie = await signIn(t, 'admin.e');

      const s = (await get('/summary').expect(200)).body;
      expect(s.asOf).toBe('2026-12-01');
      expect(s.members).toEqual({ total: 3, newThisMonth: 1, changePct: 50 });
      expect(s.todaysCollection).toMatchObject({ amountPaise: rs(250), receipts: 1, modes: ['upi'] });

      const flows = (await get('/flows').expect(200)).body;
      expect(flows.months.at(-1)).toEqual({ month: '2026-11', label: 'November 2026', collectedPaise: rs(100), disbursedPaise: 0 });
      expect((await get('/recent-transactions').expect(200)).body.items).toHaveLength(1);
    });
  });

  describe('per-person permission overrides apply immediately', () => {
    it('granting dashboard.society to a cashier opens the society dashboard', async () => {
      await get('/summary', cashierCookie).expect(403);
      await t.db.insert(staffPermissionOverrides).values({ staffId: cashier.id, permissionKey: 'dashboard.society', effect: 'grant' });
      await get('/summary', cashierCookie).expect(200);
    });

    it('revoking cash.post closes the counter dashboard and shows in /auth/me', async () => {
      await t.db.insert(staffPermissionOverrides).values({ staffId: cashier.id, permissionKey: 'cash.post', effect: 'revoke' });
      await get('/my-counter', cashierCookie).expect(403);
      const me = await t.request().get('/api/v1/auth/me').set('Cookie', cashierCookie).expect(200);
      expect(me.body.permissions).not.toContain('cash.post');
    });
  });
});
