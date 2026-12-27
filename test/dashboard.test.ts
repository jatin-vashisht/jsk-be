import type { ScheduleRow } from '../src/modules/loans/emi';
import type { ReferenceIds } from '../src/db/seed/reference';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories, rs } from './helpers/factories';
import { createStaff, signIn } from './helpers/staff';

/**
 * Dashboard (PRD §5.4, Figma 6-120 and 53-2749) against one fixed scenario.
 * "Today" is Thursday 12 Nov 2026 (IST); the month started 1 Nov.
 * Every loan is ₹12,000 at 12% for 12 months → EMI ₹1,066.
 */
const EMI = rs(1_066);
const D = (time: string, day = '2026-11-12') => `${day}T${time}:00+05:30`;

describe('Dashboard', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: string;
  let cashier: string;
  let ids: Record<string, string> = {};
  const loanRows: Record<string, ScheduleRow[]> = {};
  const loanNos: Record<string, string> = {};

  beforeAll(async () => {
    t = await createTestApp();
    ref = await resetDb(t.db);
    const f = factories(t.db, ref);
    const superAdmin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'admin.d' });
    const meena = await createStaff(t.db, ref, { role: 'CASHIER', username: 'cashier.d', counterLabel: 'Counter 1' });
    await createStaff(t.db, ref, { role: 'DATA_ENTRY', username: 'entry.d' });
    await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'bm.d' });

    // ── Members: 5 counted now (active/dormant); 4 counted on 1 Nov ──────────────────────────
    const m1 = await f.member({ name: 'Ramesh Kumar Gupta', joinedOn: '2020-01-01' });
    const m2 = await f.member({ name: 'Sunita Devi', joinedOn: '2026-11-03', kyc: 'pending' });
    const m3 = await f.member({ name: 'Harpreet Kaur', status: 'dormant', joinedOn: '2019-05-05', branch: 'BADLI' });
    await f.member({ name: 'Sanjay Kumar Sharma', status: 'pending_approval', joinedOn: '2026-11-10', kyc: 'pending' });
    await f.member({ name: 'Left Member', status: 'deactivated', joinedOn: '2018-02-02', deactivatedOn: '2026-11-05' });
    const m6 = await f.member({ name: 'Pooja Sharma', joinedOn: '2026-10-20' });
    const m7 = await f.member({ name: 'Mohd. Arif Khan', joinedOn: '2026-11-08', branch: 'BADLI', kyc: 'pending' });

    // ── Deposits: ₹1,82,000 in 4 accounts (share capital and closed accounts don't count) ───────
    const sb = await f.account(m1.id, { product: 'SB', balance: 50_000, no: 'SB-0412' });
    await f.account(m1.id, { product: 'CD', balance: 20_000 });
    const rd = await f.account(m6.id, { product: 'RD', balance: 12_000, no: 'RD-0219-01' });
    const fd = await f.account(m3.id, { product: 'FD', balance: 100_000, branch: 'BADLI', no: 'FD-0958' });
    await f.account(m1.id, { product: 'SHARE', balance: 1_000 });
    await f.account(m6.id, { product: 'SB', balance: 0, status: 'closed' });

    // ── Loans ────────────────────────────────────────────────────────────────────────────────
    const L = async (key: string, memberId: string, o: Parameters<typeof f.loan>[1]) => {
      const { loan, rows } = await f.loan(memberId, o);
      ids[key] = loan.id;
      loanRows[key] = rows;
      loanNos[key] = loan.loanNo;
      if (o.issuedOn && o.status !== 'pending_approval') {
        await f.txn({ type: 'disbursal', mode: 'neft', amount: 12_000, at: D('12:00', o.issuedOn), memberId, loanId: loan.id, postedBy: superAdmin.id });
      }
      return loan;
    };
    await L('regular', m1.id, { issuedOn: '2026-06-25', firstDue: '2026-07-25', paidCount: 4 }); // next due 25 Nov
    await L('dueWeek', m6.id, { issuedOn: '2026-07-15', firstDue: '2026-08-15', paidCount: 3 }); // due 15 Nov
    await L('overdue', m2.id, { issuedOn: '2026-08-05', firstDue: '2026-09-05', paidCount: 2 }); // 5 Nov unpaid → 7 days
    const npa = await L('npa', m3.id, { issuedOn: '2026-07-10', firstDue: '2026-08-10', paidCount: 1, branch: 'BADLI' }); // 10 Sep unpaid → 63 days
    await L('dueToday', m6.id, { issuedOn: '2026-09-12', firstDue: '2026-10-12', paidCount: 1 }); // 12 Nov unpaid
    await L('paidToday', m1.id, { issuedOn: '2026-09-12', firstDue: '2026-10-12', paidCount: 1 }); // 12 Nov paid below
    await L('closed', m1.id, { status: 'closed', firstDue: '2025-02-10', months: 12 });
    await L('pending', m7.id, { status: 'pending_approval' });

    // Guarantors of the NPA loan: one notified after it fell overdue, one not.
    await f.guarantor(npa.id, m1.id);
    await f.guarantor(npa.id, m6.id);
    await f.notice(npa.id, m1.id, '2026-10-15T11:00:00+05:30');
    await f.guarantor(ids.overdue, m6.id); // not NPA → not counted

    // ── Earlier collections ──────────────────────────────────────────────────────────────────
    await f.txn({ type: 'deposit', mode: 'cash', amount: 10_000, at: D('11:00', '2026-03-10'), memberId: m1.id, accountId: sb.id });
    await f.txn({ type: 'emi', mode: 'cash', amount: 1_066, at: D('11:00', '2026-09-05'), memberId: m2.id, loanId: ids.overdue });
    await f.txn({ type: 'deposit', mode: 'cash', amount: 3_000, at: D('11:00', '2026-10-05'), memberId: m1.id, accountId: sb.id });
    await f.txn({ type: 'emi', mode: 'upi', amount: 1_000, at: D('11:00', '2026-10-15'), memberId: m6.id, loanId: ids.dueWeek });
    await f.txn({ type: 'deposit', mode: 'cash', amount: 2_000, at: D('12:00', '2026-10-15'), memberId: m6.id, accountId: rd.id });
    await f.txn({ type: 'deposit', mode: 'cash', amount: 2_000, at: D('11:00', '2026-11-05'), memberId: m1.id, accountId: sb.id });

    // ── Today ────────────────────────────────────────────────────────────────────────────────
    await f.txn({ type: 'deposit', mode: 'cheque', amount: 50_000, at: D('08:47'), status: 'pending_clearance', memberId: m3.id, accountId: fd.id, branch: 'BADLI' });
    await f.txn({ type: 'emi', mode: 'cash', amount: 500, at: D('09:12'), memberId: m2.id, loanId: ids.overdue, postedBy: meena.id });
    await f.pay(ids.overdue, loanRows.overdue[2], rs(500), '2026-11-12');
    await f.txn({ type: 'withdrawal', mode: 'cash', amount: 1_000, at: D('09:31'), memberId: m1.id, accountId: sb.id, postedBy: meena.id });
    await L('issuedToday', m7.id, { issuedOn: '2026-11-12', firstDue: '2026-12-12', paidCount: 0, branch: 'BADLI' }); // disbursal 12:00
    await f.txn({ type: 'deposit', mode: 'cash', amount: 2_000, at: D('10:15'), memberId: m6.id, accountId: rd.id, postedBy: meena.id });
    await f.txn({ type: 'emi', mode: 'upi', amount: 1_066, at: D('10:42'), memberId: m1.id, loanId: ids.paidToday, postedBy: superAdmin.id });
    await f.pay(ids.paidToday, loanRows.paidToday[1], EMI, '2026-11-12');
    await f.txn({ type: 'fee', mode: 'cash', amount: 750, at: D('11:00'), memberId: m7.id, postedBy: superAdmin.id, branch: 'BADLI' });

    admin = await signIn(t, 'admin.d');
    cashier = await signIn(t, 'cashier.d');
  });
  afterAll(() => t.close());

  const get = (path: string, cookie = admin) => t.request().get(`/api/v1/dashboard${path}`).set('Cookie', cookie);

  /** Principal outstanding + unpaid interest on instalments due up to today. */
  const outstanding = async (key: string) => {
    const rows = loanRows[key];
    const paid: Record<number, number> = {};
    for (const r of rows) paid[r.n] = 0;
    // Mirror the fixture: paidCount instalments full, plus the explicit payments above.
    const paidCount = { regular: 4, dueWeek: 3, overdue: 2, npa: 1, dueToday: 1, paidToday: 2, issuedToday: 0 }[key]!;
    for (const r of rows.slice(0, paidCount)) paid[r.n] = r.emiPaise;
    if (key === 'overdue') paid[3] = rs(500);
    const principal = rows.reduce((n, r) => n + r.principalPaise, 0) - rows.slice(0, paidCount).reduce((n, r) => n + r.principalPaise, 0) - (key === 'overdue' ? Math.max(0, rs(500) - rows[2].interestPaise) : 0);
    const interest = rows.filter((r) => r.dueDate <= '2026-11-12' && paid[r.n] < r.emiPaise).reduce((n, r) => n + Math.max(0, r.interestPaise - paid[r.n]), 0);
    return principal + interest;
  };

  describe('access', () => {
    it('requires sign-in', async () => {
      await t.request().get('/api/v1/dashboard/summary').expect(401);
    });

    it('society-wide figures are for super admin / branch manager / accountant only', async () => {
      await get('/summary', cashier).expect(403);
      await get('/summary', await signIn(t, 'bm.d')).expect(200);
    });

    it('the counter dashboard needs cash permission', async () => {
      await get('/my-counter', cashier).expect(200);
      await get('/my-counter', await signIn(t, 'entry.d')).expect(403);
    });
  });

  describe('GET /summary — the four KPI cards', () => {
    it('Total Members: active + dormant, new this month, change since the 1st', async () => {
      const res = await get('/summary').expect(200);
      expect(res.body.asOf).toBe('2026-11-12');
      expect(res.body.members).toEqual({ total: 5, newThisMonth: 2, changePct: 25 });
    });

    it('Loan Outstanding: active loans, principal + unpaid interest, schemes in use', async () => {
      const res = await get('/summary').expect(200);
      const expected = (await Promise.all(['regular', 'dueWeek', 'overdue', 'npa', 'dueToday', 'paidToday', 'issuedToday'].map(outstanding))).reduce((a, b) => a + b, 0);
      expect(res.body.loans).toMatchObject({ activeCount: 7, schemeCount: 6, outstandingPaise: expected });
      expect(typeof res.body.loans.changePct).toBe('number');
    });

    it('Total Deposits: SB + CD + RD + FD balances, by product, change since the 1st', async () => {
      const res = await get('/summary').expect(200);
      expect(res.body.deposits).toEqual({
        totalPaise: rs(182_000),
        accountCount: 4,
        byProduct: [
          { product: 'SB', label: 'Savings', accounts: 1, balancePaise: rs(50_000) },
          { product: 'CD', label: 'Compulsory deposit', accounts: 1, balancePaise: rs(20_000) },
          { product: 'RD', label: 'Recurring deposit', accounts: 1, balancePaise: rs(12_000) },
          { product: 'FD', label: 'Fixed deposit', accounts: 1, balancePaise: rs(100_000) },
        ],
        // this month: +2,000 (5 Nov) −1,000 (today) +2,000 (today); the cheque is still clearing
        changePct: 1.7,
      });
    });

    it("Today's Collection: completed money received today, vs an average October working day", async () => {
      const res = await get('/summary').expect(200);
      // 500 EMI + 2,000 RD + 1,066 EMI + 750 fee = 4,316; October: 6,000 over 2 working days = 3,000/day
      expect(res.body.todaysCollection).toEqual({ amountPaise: rs(4_316), receipts: 4, modes: ['cash', 'upi'], changePct: 43.9 });
    });
  });

  describe('GET /flows — collections vs disbursements', () => {
    it('6M: the six complete months before this one, in paise', async () => {
      const res = await get('/flows?range=6m').expect(200);
      expect(res.body.range).toBe('6m');
      expect(res.body.months).toEqual([
        { month: '2026-05', label: 'May 2026', collectedPaise: 0, disbursedPaise: 0 },
        { month: '2026-06', label: 'June 2026', collectedPaise: 0, disbursedPaise: rs(12_000) },
        { month: '2026-07', label: 'July 2026', collectedPaise: 0, disbursedPaise: rs(24_000) },
        { month: '2026-08', label: 'August 2026', collectedPaise: 0, disbursedPaise: rs(12_000) },
        { month: '2026-09', label: 'September 2026', collectedPaise: rs(1_066), disbursedPaise: rs(24_000) },
        { month: '2026-10', label: 'October 2026', collectedPaise: rs(6_000), disbursedPaise: 0 },
      ]);
    });

    it('6M totals: vs the previous 6 months, new loans, EMI collection efficiency vs 95% target', async () => {
      const res = await get('/flows?range=6m').expect(200);
      expect(res.body.totals).toEqual({
        collectedPaise: rs(7_066),
        previousCollectedPaise: rs(10_000),
        collectedChangePct: -29.3,
        disbursedPaise: rs(72_000),
        newLoans: 6,
        // 14 EMIs fell due May–Oct; 12 are paid
        efficiencyPct: 85.7,
        efficiencyTargetPct: 95,
      });
    });

    it('1Y: twelve months; no change % when the previous year had nothing', async () => {
      const res = await get('/flows?range=1y').expect(200);
      expect(res.body.months).toHaveLength(12);
      expect(res.body.months[0].month).toBe('2025-11');
      expect(res.body.totals).toMatchObject({ collectedPaise: rs(17_066), previousCollectedPaise: 0, collectedChangePct: null, newLoans: 6 });
    });

    it('rejects an unknown range', async () => {
      const res = await get('/flows?range=2y').expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('GET /portfolio — loan health', () => {
    it('splits active loans into Regular / Due this week / Overdue 1–30 / NPA 30+', async () => {
      const res = await get('/portfolio').expect(200);
      const sum = async (...keys: string[]) => (await Promise.all(keys.map(outstanding))).reduce((a, b) => a + b, 0);
      expect(res.body.activeLoans).toBe(7);
      expect(res.body.buckets).toEqual([
        { key: 'regular', label: 'Regular', count: 3, outstandingPaise: await sum('regular', 'paidToday', 'issuedToday') },
        { key: 'due_this_week', label: 'Due this week', count: 2, outstandingPaise: await sum('dueWeek', 'dueToday') },
        { key: 'overdue_1_30', label: 'Overdue 1–30 days', count: 1, outstandingPaise: await sum('overdue') },
        { key: 'npa_30_plus', label: 'NPA · 30+ days', count: 1, outstandingPaise: await sum('npa') },
      ]);
      expect(res.body.outstandingPaise).toBe(res.body.buckets.reduce((n: number, b: { outstandingPaise: number }) => n + b.outstandingPaise, 0));
    });

    it('flags money at risk and guarantors of NPA loans not yet notified', async () => {
      const res = await get('/portfolio').expect(200);
      expect(res.body.atRisk).toEqual({ loans: 1, outstandingPaise: await outstanding('npa'), guarantorsNotNotified: 1 });
    });
  });

  describe('GET /recent-transactions — today', () => {
    it('lists the latest entries with screen labels, newest first', async () => {
      const res = await get('/recent-transactions').expect(200);
      expect(res.body.date).toBe('2026-11-12');
      // all 7 of today's entries (any type or status) count in the header line
      expect(res.body.totals).toEqual({ entries: 7, amountPaise: rs(50_000 + 500 + 1_000 + 12_000 + 2_000 + 1_066 + 750) });
      expect(res.body.items.map((i: { label: string; statusLabel: string; mode: string }) => [i.label, i.statusLabel, i.mode])).toEqual([
        ['Loan Disbursal', 'Processed', 'neft'],
        ['Fee', 'Received', 'cash'],
        ['EMI Repayment', 'Received', 'upi'],
        ['RD Deposit', 'Received', 'cash'],
        ['Withdrawal', 'Paid out', 'cash'],
        ['EMI Repayment', 'Partial', 'cash'],
      ]);
      const fee = res.body.items[1];
      expect(fee).toMatchObject({ type: 'fee', direction: 'in', amountPaise: rs(750), status: 'completed', member: { memberNo: expect.stringMatching(/^10\d{4}$/), name: 'Mohd. Arif Khan' } });
      expect(new Date(fee.at).toISOString()).toBe('2026-11-12T05:30:00.000Z');
      expect(res.body.items[0]).toMatchObject({ type: 'disbursal', direction: 'out', amountPaise: rs(12_000) });
    });

    it('filters by Deposits / EMIs / Disbursals', async () => {
      const labels = async (type: string) => (await get(`/recent-transactions?type=${type}&limit=10`).expect(200)).body.items.map((i: { label: string; statusLabel: string }) => `${i.label}/${i.statusLabel}`);
      expect(await labels('deposits')).toEqual(['RD Deposit/Received', 'FD Deposit/Clearing']);
      expect(await labels('emis')).toEqual(['EMI Repayment/Received', 'EMI Repayment/Partial']);
      expect(await labels('disbursals')).toEqual(['Loan Disbursal/Processed']);
    });

    it('caps the limit', async () => {
      await get('/recent-transactions?limit=500').expect(400);
    });
  });

  describe('GET /emis-due — today and the last 7 days', () => {
    it('lists late, due-today and paid-today instalments with the expected total', async () => {
      const res = await get('/emis-due').expect(200);
      expect(res.body).toMatchObject({ date: '2026-11-12', count: 4, expectedPaise: 4 * EMI });
      expect(res.body.items.map((i: { loanNo: string; status: string; daysLate: number; n: number; of: number }) => [i.loanNo, i.status, i.daysLate, `${i.n}/${i.of}`])).toEqual([
        [loanNos.overdue, 'late', 7, '3/12'],
        [loanNos.npa, 'late', 2, '4/12'],
        [loanNos.dueToday, 'due_today', 0, '2/12'],
        [loanNos.paidToday, 'paid', 0, '2/12'],
      ]);
      expect(res.body.items[0]).toMatchObject({ member: { name: 'Sunita Devi' }, emiPaise: EMI, paidPaise: rs(500), dueDate: '2026-11-05' });
    });
  });

  describe("GET /my-counter — the cashier's own day", () => {
    it('totals only what this staff member posted today', async () => {
      const res = await get('/my-counter', cashier).expect(200);
      expect(res.body.staff).toMatchObject({ counterLabel: 'Counter 1', branchName: 'Head Office, Badli' });
      expect(res.body.collected).toEqual({ amountPaise: rs(2_500), receipts: 2 });
      expect(res.body.paidOut).toEqual({ amountPaise: rs(1_000), entries: 1 });
      expect(res.body.byType).toEqual({
        deposit: { amountPaise: rs(2_000), entries: 1 },
        emi: { amountPaise: rs(500), entries: 1 },
        withdrawal: { amountPaise: rs(1_000), entries: 1 },
        fee: { amountPaise: 0, entries: 0 },
      });
      expect(res.body.recentEntries.map((e: { typeLabel: string; signedAmountPaise: number }) => [e.typeLabel, e.signedAmountPaise])).toEqual([
        ['Deposit · RD', rs(2_000)],
        ['Withdrawal · Savings', -rs(1_000)],
        [`EMI · ${loanNos.overdue}`, rs(500)],
      ]);
    });

    it("shows the branch's EMIs due and members waiting for KYC", async () => {
      const res = await get('/my-counter', cashier).expect(200);
      expect(res.body.emisDue).toMatchObject({ count: 3, collected: 1, pending: 2 });
      expect(res.body.kycPending).toBe(2);
      // Not topped up this morning: the card says so (limits.test.ts covers the rest).
      expect(res.body.workLimit).toEqual({ limitPaise: 0, usedPaise: 0, leftPaise: 0, status: 'not_topped_up', warn: false, request: null });
    });
  });
});
