import type { ReferenceIds } from '../src/db/seed/reference';
import { accountFdTerms } from '../src/modules/accounts/accounts.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { limitsNotEnforced } from './helpers/limits';
import { createStaff, signIn } from './helpers/staff';

/** Dashboard "Reports at a glance" (upstream frontend Dec 2026): day book, overdue & NPA, interest this year, FD maturity. */
describe('Dashboard: reports at a glance', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: string;
  let cashier: string;
  let behindLoan: string;

  const post = (body: object) => t.request().post('/api/v1/transactions').set('Cookie', cashier).send(body);
  const glance = (c = admin) => t.request().get('/api/v1/dashboard/reports-glance').set('Cookie', c);

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-11T12:00:00+05:30');
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'admin.g' });
    await createStaff(t.db, ref, { role: 'CASHIER', username: 'cashier.g' });
    await createStaff(t.db, ref, { role: 'DATA_ENTRY', username: 'entry.g' });
    cashier = await signIn(t, 'cashier.g');
    const f = factories(t.db, ref);
    const ramesh = await f.member({ name: 'Ramesh Kumar Gupta' });
    await f.account(ramesh.id, { product: 'SB', balance: 10_000, no: 'SB-1001' });
    const soon = await f.account(ramesh.id, { product: 'FD', balance: 50_000, no: 'FD-1001-01' });
    const later = await f.account(ramesh.id, { product: 'FD', balance: 25_000, no: 'FD-1001-02' });
    await t.db.insert(accountFdTerms).values([
      { accountId: soon.id, principalPaise: 50_000_00, termMonths: 12, maturityDate: '2026-12-01' },
      { accountId: later.id, principalPaise: 25_000_00, termMonths: 12, maturityDate: '2027-03-01' },
    ]);
    // One loan far behind (EMIs from 5 Sep unpaid → NPA), one regular.
    behindLoan = (await f.loan(ramesh.id, { issuedOn: '2026-08-10', firstDue: '2026-09-05', principal: 12_000, months: 12 })).loan.loanNo;
    await f.loan(ramesh.id, { issuedOn: '2026-10-10', firstDue: '2026-11-15', principal: 24_000, months: 12 });
    await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 1_000_00, mode: 'cash' }).expect(201); // yesterday
    t.clock.set('2026-11-12T12:00:00+05:30');
    cashier = await signIn(t, 'cashier.g');
    admin = await signIn(t, 'admin.g');
  });

  it('four tiles from the books: closing cash, overdue and NPA, interest since 1 April, FDs maturing in 30 days', async () => {
    await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 2_500_00, mode: 'cash' }).expect(201);
    await post({ kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 500_00, mode: 'cash' }).expect(201);
    const before = (await glance().expect(200)).body;
    expect(before.dayBook).toEqual({ date: '2026-11-12', closingCashPaise: 3_000_00, entries: 2, status: 'open', differencePaise: null });
    expect(before.overdue).toMatchObject({ loans: 1, npaLoans: 1 });
    expect(before.overdue.overduePaise).toBeGreaterThan(0);
    expect(before.overdue.npaOutstandingPaise).toBe(12_000_00);
    expect(before.interest).toEqual({ since: '2026-04-01', earnedPaise: 0, paidOnDepositsPaise: 0 });
    expect(before.fdMaturing).toEqual({ days: 30, count: 1, amountPaise: 50_000_00 });

    const emi = (await t.request().post(`/api/v1/loans/${behindLoan}/emis`).set('Cookie', cashier).send({ amountPaise: 1_000_00, mode: 'cash' }).expect(201)).body;
    const after = (await glance().expect(200)).body;
    expect(after.dayBook).toMatchObject({ closingCashPaise: 4_000_00, entries: 3 });
    expect(after.interest.earnedPaise).toBe(emi.allocation.interestPaise);
  });

  it('is for the society dashboard only', async () => {
    await glance(await signIn(t, 'entry.g')).expect(403);
    await glance(cashier).expect(403);
  });
});
