import { eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { accountFdTerms, accounts } from '../src/modules/accounts/accounts.schema';
import { members } from '../src/modules/members/members.schema';
import { branches } from '../src/modules/settings/settings.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { limitsNotEnforced } from './helpers/limits';
import { factories } from './helpers/factories';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Deposits screen (PRD §5.23) and the passbook (§5.8), built from the ledger. */
describe('Deposits overview, accounts list and passbook', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let cashier: TestStaff;
  let cookie: string;

  const api = (method: 'get' | 'post', path: string, body?: object, c = cookie) => {
    const r = t.request()[method](`/api/v1${path}`).set('Cookie', c);
    return body ? r.send(body) : r;
  };

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T11:00:00+05:30');
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    cookie = await signIn(t, 'meena.k');
    await factories(t.db, ref).member({ name: 'Ramesh Kumar Gupta' });
    await api('post', '/members/JSV-M-1001/fees', { mode: 'cash' }).expect(201); // CD ₹500, share ₹100
    await api('post', '/accounts', { memberNo: 'JSV-M-1001', product: 'SB', openingDepositPaise: 5_000_00, mode: 'cash' }).expect(201);
    t.clock.set('2026-11-12T11:10:00+05:30'); // small steps: the session stays alive (30-minute inactivity)
    await api('post', '/transactions', { kind: 'deposit', accountNo: 'SB-1001', amountPaise: 2_000_00, mode: 'upi', reference: 'UPI-445566' }).expect(201);
    t.clock.set('2026-11-12T11:20:00+05:30');
    await api('post', '/transactions', { kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 1_000_00, mode: 'cash' }).expect(201);
    await api('post', '/accounts', { memberNo: 'JSV-M-1001', product: 'RD', instalmentPaise: 1_500_00, tenureMonths: 24, mode: 'cash' }).expect(201);
    await api('post', '/accounts', { memberNo: 'JSV-M-1001', product: 'FD', principalPaise: 1_00_000_00, termMonths: 24, mode: 'cheque', reference: '004512' }).expect(201);
  });

  describe('passbook', () => {
    it('lists every entry with a running balance, opening and closing balances and totals', async () => {
      const { body } = await api('get', '/accounts/SB-1001/passbook?period=all').expect(200);
      expect(body).toMatchObject({
        account: { accountNo: 'SB-1001', product: 'SB', productName: 'Savings', member: { memberNo: 'JSV-M-1001', fullName: 'Ramesh Kumar Gupta' } },
        from: null,
        to: '2026-11-12',
        openingBalancePaise: 0,
        credits: { totalPaise: 7_000_00, count: 2 },
        debits: { totalPaise: 1_000_00, count: 1 },
        closingBalancePaise: 6_000_00,
      });
      expect(body.rows.map((r: { particulars: string; creditPaise: number; debitPaise: number; balancePaise: number; mode: string }) => [r.particulars, r.mode, r.creditPaise, r.debitPaise, r.balancePaise])).toEqual([
        ['Opening deposit · SB-1001', 'cash', 5_000_00, 0, 5_000_00],
        ['UPI deposit · SB-1001', 'upi', 2_000_00, 0, 7_000_00],
        ['Cash withdrawal · SB-1001', 'cash', 0, 1_000_00, 6_000_00],
      ]);
      expect(body.rows[1]).toMatchObject({ reference: 'UPI-445566', postedBy: cashier.fullName, receiptNo: 'RCPT-2026-27-000003', businessDate: '2026-11-12' });
    });

    it('credits / debits only, keeping the true running balance', async () => {
      const credits = await api('get', '/accounts/SB-1001/passbook?type=credit').expect(200);
      expect(credits.body.rows.map((r: { balancePaise: number }) => r.balancePaise)).toEqual([5_000_00, 7_000_00]);
      const debits = await api('get', '/accounts/SB-1001/passbook?type=debit').expect(200);
      expect(debits.body.rows).toHaveLength(1);
    });

    it('a period starts from the balance carried in (last 30 days)', async () => {
      t.clock.set('2026-12-25T11:00:00+05:30');
      cookie = await signIn(t, 'meena.k');
      await api('post', '/transactions', { kind: 'deposit', accountNo: 'SB-1001', amountPaise: 500_00, mode: 'cash' }).expect(201);
      const { body } = await api('get', '/accounts/SB-1001/passbook?period=30d').expect(200);
      expect(body).toMatchObject({ from: '2026-11-25', openingBalancePaise: 6_000_00, closingBalancePaise: 6_500_00, credits: { count: 1 }, debits: { count: 0 } });
      const fy = await api('get', '/accounts/SB-1001/passbook?period=fy').expect(200);
      expect(fy.body).toMatchObject({ from: '2026-04-01', openingBalancePaise: 0, closingBalancePaise: 6_500_00 });
      const q = await api('get', '/accounts/SB-1001/passbook?period=3m').expect(200);
      expect(q.body.from).toBe('2026-09-25');
    });

    it('exports the passbook as CSV', async () => {
      const res = await api('get', '/accounts/SB-1001/passbook.csv?period=all').expect(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      expect(res.headers['content-disposition']).toBe('attachment; filename="passbook-SB-1001-2026-11-12.csv"');
      const lines = res.text.trim().split('\n');
      expect(lines[0]).toBe('Date,Txn ID,Receipt,Particulars,Mode,Reference,Debit (₹),Credit (₹),Balance (₹)');
      expect(lines[3]).toBe('2026-11-12,TXN-200007,PAY-2026-27-000001,Cash withdrawal · SB-1001,cash,,1000,,6000');
    });

    it('404 for an unknown account; needs deposits.view', async () => {
      await api('get', '/accounts/SB-9999/passbook').expect(404);
      const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
      await api('get', '/accounts/SB-1001/passbook', undefined, await signIn(t, de.username)).expect(403);
    });
  });

  describe('Deposits screen', () => {
    it('KPIs, schemes and member capital', async () => {
      await t.db.update(accounts).set({ blockedPaise: 2_000_00 }).where(eq(accounts.accountNo, 'SB-1001'));
      const [fd] = await t.db.select().from(accounts).where(eq(accounts.accountNo, 'FD-1001-01'));
      await t.db.update(accountFdTerms).set({ maturityDate: '2026-12-01' }).where(eq(accountFdTerms.accountId, fd.id));
      const { body } = await api('get', '/deposits/overview').expect(200);
      expect(body.totals).toEqual({
        depositsPaise: 1_07_500_00, // savings 6,000 + RD 1,500 + FD 1,00,000 (compulsory and shares are member capital)
        accounts: 3,
        changePct: null, // everything arrived this month
        blockedPaise: 2_000_00,
        blockedAccounts: 1,
        maturing: { paise: 1_00_000_00, count: 1 },
        interestPaidFyPaise: 0,
      });
      expect(body.schemes).toEqual([
        { product: 'SB', name: 'Savings', rateBp: 400, accounts: 1, balancePaise: 6_000_00, blockedPaise: 2_000_00, sharePct: 5.6 },
        { product: 'RD', name: 'Recurring deposit', rateBp: 650, accounts: 1, balancePaise: 1_500_00, blockedPaise: 0, sharePct: 1.4 },
        { product: 'FD', name: 'Fixed deposit (2 years)', rateBp: 750, accounts: 1, balancePaise: 1_00_000_00, blockedPaise: 0, sharePct: 93 },
      ]);
      expect(body.memberCapital).toEqual({ shareCapital: { paise: 100_00, members: 1 }, compulsory: { paise: 500_00, members: 1 } });
      // For the Branch filter: open offices (not field zones), in display order.
      expect(body.branches).toEqual([
        { id: ref.branches.HO, name: 'Head Office, Badli' },
        { id: ref.branches.BADLI, name: 'Badli Branch' },
      ]);
    });

    it('accounts recorded without a scheme (before schemes existed) count under their product’s main scheme', async () => {
      const [sb] = await t.db.select().from(accounts).where(eq(accounts.accountNo, 'SB-1001'));
      await factories(t.db, ref).account(sb.memberId, { product: 'SB', balance: 4_000, no: 'SB-1001-2' });
      await factories(t.db, ref).account(sb.memberId, { product: 'FD', balance: 20_000, no: 'FD-1001-09' });
      await factories(t.db, ref).account(sb.memberId, { product: 'FD', balance: 5_000, no: 'FD-1001-08', status: 'closed' });
      const { body } = await api('get', '/deposits/overview').expect(200);
      expect(body.schemes.map((s: { product: string; accounts: number; balancePaise: number }) => [s.product, s.accounts, s.balancePaise])).toEqual([
        ['SB', 2, 10_000_00],
        ['RD', 1, 1_500_00],
        ['FD', 2, 1_20_000_00],
      ]);
      expect(body.totals).toMatchObject({ accounts: 5, depositsPaise: 1_31_500_00 });
    });

    it('the Branch filter keeps a closed branch while it still holds deposit accounts', async () => {
      await t.db.update(branches).set({ active: false }).where(eq(branches.id, ref.branches.HO));
      await t.db.update(branches).set({ active: false }).where(eq(branches.id, ref.branches.BADLI));
      const { body } = await api('get', '/deposits/overview').expect(200);
      expect(body.branches).toEqual([{ id: ref.branches.HO, name: 'Head Office, Badli' }]);
    });

    it('exports the filtered accounts as CSV (every page, not just the first)', async () => {
      const res = await api('get', '/deposits/accounts.csv').expect(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      expect(res.headers['content-disposition']).toBe('attachment; filename="deposit-accounts-2026-11-12.csv"');
      const lines = res.text.trim().split('\n');
      expect(lines[0]).toBe('Account,Member ID,Member,Mobile,Scheme,Rate (% p.a.),Balance (₹),Blocked (₹),Available (₹),Details,Status,Branch,Opened on');
      expect(lines).toHaveLength(4);
      const [m] = await t.db.select().from(members).where(eq(members.memberNo, 'JSV-M-1001'));
      expect(lines[3]).toBe(`SB-1001,JSV-M-1001,Ramesh Kumar Gupta,${m.mobile},Savings,4,6000,0,6000,Withdrawable,Active,"Head Office, Badli",2026-11-12`);
      expect(lines[1]).toBe(`FD-1001-01,JSV-M-1001,Ramesh Kumar Gupta,${m.mobile},Fixed deposit,7.5,100000,0,100000,Matures 12 Nov 2028 · pays out to savings,Active,"Head Office, Badli",2026-11-12`);
      // Same filters as the list; 25 rows are more than one page of 10.
      for (let i = 0; i < 22; i++) await factories(t.db, ref).account(m.id, { product: 'RD', balance: 100, no: `RD-1001-${String(i + 20)}` });
      await t.db.update(accounts).set({ status: 'closure_requested' }).where(eq(accounts.accountNo, 'RD-1001-20'));
      expect((await api('get', '/deposits/accounts.csv?tab=RD&status=all').expect(200)).text.trim().split('\n')).toHaveLength(24);
      const closure = (await api('get', '/deposits/accounts.csv?status=closure_requested').expect(200)).text.trim().split('\n');
      expect(closure[1]).toMatch(/^RD-1001-20,.*,Closure requested,/);
      const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
      await api('get', '/deposits/accounts.csv', undefined, await signIn(t, de.username)).expect(403);
    });

    it('accounts list: tabs, search, details (not compulsory or shares)', async () => {
      const all = await api('get', '/deposits/accounts').expect(200);
      expect(all.body.total).toBe(3);
      expect(all.body.items.map((a: { accountNo: string; detail: string }) => [a.accountNo, a.detail])).toEqual([
        ['FD-1001-01', 'Matures 12 Nov 2028 · pays out to savings'],
        ['RD-1001-01', '₹1,500 a month · 1 of 24 paid'],
        ['SB-1001', 'Withdrawable'],
      ]);
      expect(all.body.items[2]).toMatchObject({ product: 'SB', member: { memberNo: 'JSV-M-1001', fullName: 'Ramesh Kumar Gupta' }, rateBp: 400, balancePaise: 6_000_00, availablePaise: 6_000_00, status: 'active' });
      expect((await api('get', '/deposits/accounts?tab=SB').expect(200)).body.total).toBe(1);
      await t.db.update(accounts).set({ blockedPaise: 1_000_00 }).where(eq(accounts.accountNo, 'SB-1001'));
      const blocked = await api('get', '/deposits/accounts?tab=blocked').expect(200);
      expect(blocked.body.items.map((a: { accountNo: string; availablePaise: number }) => [a.accountNo, a.availablePaise])).toEqual([['SB-1001', 5_000_00]]);
      expect((await api('get', '/deposits/accounts?q=ramesh').expect(200)).body.total).toBe(3);
      expect((await api('get', '/deposits/accounts?q=FD-1001').expect(200)).body.total).toBe(1);
      expect((await api('get', `/deposits/accounts?branchId=${ref.branches.BADLI}`).expect(200)).body.total).toBe(0);
    });

    it('an empty register shows zeros', async () => {
      ref = await resetDb(t.db);
      await createStaff(t.db, ref, { role: 'CASHIER', username: 'solo' });
      const { body } = await api('get', '/deposits/overview', undefined, await signIn(t, 'solo')).expect(200);
      expect(body.totals).toMatchObject({ depositsPaise: 0, accounts: 0, changePct: null, maturing: { paise: 0, count: 0 } });
      expect(body.schemes.every((s: { sharePct: number }) => s.sharePct === 0)).toBe(true);
      expect(body.memberCapital).toEqual({ shareCapital: { paise: 0, members: 0 }, compulsory: { paise: 0, members: 0 } });
    });

    it('the change since the start of the month', async () => {
      t.clock.set('2026-12-03T11:00:00+05:30');
      cookie = await signIn(t, 'meena.k');
      await api('post', '/transactions', { kind: 'deposit', accountNo: 'SB-1001', amountPaise: 10_750_00, mode: 'cash' }).expect(201);
      const { body } = await api('get', '/deposits/overview').expect(200);
      expect(body.totals).toMatchObject({ depositsPaise: 1_18_250_00, changePct: 10 }); // 10,750 on top of 1,07,500
    });

    it('accounts without RD/FD terms (older records) still list', async () => {
      const [m] = await t.db.select().from(accounts).where(eq(accounts.accountNo, 'SB-1001'));
      await factories(t.db, ref).account(m.memberId, { product: 'RD', balance: 3_000, no: 'RD-1001-09' });
      await factories(t.db, ref).account(m.memberId, { product: 'FD', balance: 9_000, no: 'FD-1001-09' });
      const { body } = await api('get', '/deposits/accounts?q=-09').expect(200);
      expect(body.items.map((a: { accountNo: string; detail: string }) => [a.accountNo, a.detail])).toEqual([
        ['FD-1001-09', 'Fixed deposit'],
        ['RD-1001-09', 'Recurring deposit'],
      ]);
    });

    it('status filter and a literal % in the search', async () => {
      await t.db.update(accounts).set({ status: 'closed' }).where(eq(accounts.accountNo, 'RD-1001-01'));
      expect((await api('get', '/deposits/accounts').expect(200)).body.total).toBe(2);
      expect((await api('get', '/deposits/accounts?status=all').expect(200)).body.total).toBe(3);
      expect((await api('get', '/deposits/accounts?q=100%25').expect(200)).body.total).toBe(0);
    });

    it('needs deposits.view', async () => {
      const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
      const c = await signIn(t, de.username);
      await api('get', '/deposits/overview', undefined, c).expect(403);
      await api('get', '/deposits/accounts', undefined, c).expect(403);
    });
  });
});
