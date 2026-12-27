import { and, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { accounts } from '../src/modules/accounts/accounts.schema';
import { journalEntries, journalLines, loanAllocations, transactions } from '../src/modules/cash/cash.schema';
import { accountLiens, guarantorNotices, loanGuarantors, loanInstallments, loans } from '../src/modules/loans/loans.schema';
import { loanSchemes } from '../src/modules/settings/settings.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { limitsNotEnforced } from './helpers/limits';
import { createStaff, signIn } from './helpers/staff';

/** Loan servicing (PRD §5.15, §5.18–5.22): EMIs, late fees, closure, foreclosure, repayments, guarantors, recovery. */
describe('Loans: EMIs to closure', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let cookie: string; // branch manager: can do everything here
  const LOAN = 'LN-2026-0001';

  const call = (method: 'get' | 'post', path: string, body?: object, c = cookie) => {
    const r = t.request()[method](`/api/v1${path}`).set('Cookie', c);
    return body ? r.send(body) : r;
  };
  const pay = (amountPaise: number, extra: object = {}) => call('post', `/loans/${LOAN}/emis`, { amountPaise, mode: 'cash', ...extra });
  const at = async (iso: string) => {
    t.clock.set(iso);
    cookie = await signIn(t, 'priya.s');
  };
  const loanRow = async () => (await t.db.select().from(loans).where(eq(loans.loanNo, LOAN)))[0];
  const blocked = async (no: string) => (await t.db.select().from(accounts).where(eq(accounts.accountNo, no)))[0].blockedPaise;

  async function issueLoan(amountPaise = 2_00_000_00, scheme = 'PERSONAL', tenureMonths = 24) {
    await call('post', '/loans', { memberNo: 'JSV-M-1001', schemeCode: scheme, purpose: 'Shop stock', amountPaise, tenureMonths, emiDay: 5, guarantors: ['JSV-M-1002', 'JSV-M-1003'], submit: true }).expect(201);
    const block = amountPaise / 5;
    await call('post', `/loans/${LOAN}/blocks`, { blocks: [{ memberNo: 'JSV-M-1002', accountNo: 'SB-1002', amountPaise: block }, { memberNo: 'JSV-M-1003', accountNo: 'SB-1003', amountPaise: block }] }).expect(200);
    const c = await call('post', '/approvals/challenges', { action: 'loan.approve', recordId: LOAN }).expect(201);
    await call('post', `/loans/${LOAN}/approve`, { challengeId: c.body.challengeId, otp: '123456' }).expect(200);
    await call('post', `/loans/${LOAN}/issue`, { payout: 'savings' }).expect(200);
  }

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T11:00:00+05:30');
    ref = await resetDb(t.db);
    // These flows were worked out at 12 % a year. Servicing uses the rate the loan was issued at, so the
    // society's 1.5 %-a-month rule (emi.spec.ts, settings tests) doesn't change what is checked here.
    await t.db.update(loanSchemes).set({ rateBp: 1200 });
    await limitsNotEnforced(t.db);
    await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s' });
    cookie = await signIn(t, 'priya.s');
    const f = factories(t.db, ref);
    const ramesh = await f.member({ name: 'Ramesh Kumar Gupta' });
    await f.account(ramesh.id, { product: 'SB', balance: 70_000, no: 'SB-1001' });
    const sunita = await f.member({ name: 'Sunita Devi', no: 'JSV-M-1002' });
    await f.account(sunita.id, { product: 'SB', balance: 60_000, no: 'SB-1002' });
    const mohan = await f.member({ name: 'Mohan Lal', no: 'JSV-M-1003' });
    await f.account(mohan.id, { product: 'SB', balance: 60_000, no: 'SB-1003' });
    await issueLoan(); // ₹2,00,000 · 12% · 24 months · EMI ₹9,415 from 5 Dec 2026
  });

  it('an EMI on time: interest first, then principal; the receipt; the schedule and outstanding move', async () => {
    await at('2026-12-05T11:00:00+05:30');
    const due = await call('get', `/loans/${LOAN}/due`).expect(200);
    expect(due.body).toMatchObject({ nextEmi: { n: 1, dueDate: '2026-12-05', emiPaise: 9_415_00 }, overdueEmis: 0, lateFeePaise: 0, duePaise: 9_415_00 });
    const r = await pay(9_415_00).expect(201);
    expect(r.body).toMatchObject({
      receiptNo: expect.stringMatching(/^RCPT-2026-27-\d{6}$/),
      loanNo: LOAN,
      amountPaise: 9_415_00,
      mode: 'cash',
      allocation: { principalPaise: 7_415_00, interestPaise: 2_000_00, lateFeePaise: 0 },
      instalments: [{ n: 1, paidPaise: 9_415_00, emiPaise: 9_415_00, fullyPaid: true }],
      outstandingAfterPaise: 1_92_585_00,
      closed: false,
      member: { memberNo: 'JSV-M-1001', fullName: 'Ramesh Kumar Gupta' },
    });
    const l = await loanRow();
    expect(l.principalOutstandingPaise).toBe(1_92_585_00);
    const [txn] = await t.db.select().from(transactions).where(eq(transactions.txnNo, r.body.txnNo));
    expect(txn).toMatchObject({ type: 'emi', direction: 'in', loanId: l.id });
    const [alloc] = await t.db.select().from(loanAllocations).where(eq(loanAllocations.txnId, txn.id));
    expect(alloc).toMatchObject({ installmentN: 1, principalPaise: 7_415_00, interestPaise: 2_000_00, lateFeePaise: 0 });
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.txnId, txn.id));
    const lines = await t.db.select({ gl: journalLines.glCode, debit: journalLines.debitPaise, credit: journalLines.creditPaise }).from(journalLines).where(eq(journalLines.entryId, entry.id));
    expect(lines).toEqual(expect.arrayContaining([{ gl: 'CASH', debit: 9_415_00, credit: 0 }, { gl: 'LOANS', debit: 0, credit: 7_415_00 }, { gl: 'INT_INCOME', debit: 0, credit: 2_000_00 }]));
    const d = await call('get', `/loans/${LOAN}`).expect(200);
    expect(d.body).toMatchObject({ emisPaid: 1, nextDue: '2027-01-05', outstandingPaise: 1_92_585_00, statusLabel: 'Regular' });
    expect(d.body.schedule[0]).toMatchObject({ n: 1, status: 'paid', balanceAfterPaise: 1_92_585_00 });
    expect(d.body.schedule[1]).toMatchObject({ n: 2, status: 'next_due' });
  });

  it('late: no late fee within 15 days, then 0.25% of the EMI once; part payments; overdue, then NPA', async () => {
    await at('2026-12-06T11:00:00+05:30');
    expect((await call('get', `/loans/${LOAN}`).expect(200)).body.statusLabel).toBe('Overdue 1 day');
    await at('2026-12-20T11:00:00+05:30'); // EMI 1 is 15 days late: still inside the grace window
    let due = (await call('get', `/loans/${LOAN}/due`).expect(200)).body;
    expect(due).toMatchObject({ overdueEmis: 1, overduePaise: 9_415_00, lateFeePaise: 0, duePaise: 9_415_00 });
    expect((await call('get', '/loans?tab=overdue').expect(200)).body.items[0]).toMatchObject({ loanNo: LOAN, statusLabel: 'Overdue 15 days', overduePaise: 9_415_00 });

    await at('2026-12-21T11:00:00+05:30'); // 16 days late: 0.25% of ₹9,415 = ₹24, charged once
    due = (await call('get', `/loans/${LOAN}/due`).expect(200)).body;
    expect(due).toMatchObject({ lateFeePaise: 24_00, duePaise: 9_439_00 });
    expect((await call('get', '/repayments?tab=overdue').expect(200)).body.items[0]).toMatchObject({ loanNo: LOAN, emiNo: 1, amountPaise: 9_415_00, lateFeePaise: 24_00, daysOverdue: 16 });
    const r = await pay(5_000_00, { mode: 'upi', reference: 'UPI-551100' }).expect(201);
    expect(r.body.allocation).toEqual({ lateFeePaise: 24_00, interestPaise: 2_000_00, principalPaise: 2_976_00 });
    expect(r.body.instalments).toEqual([{ n: 1, paidPaise: 4_976_00, emiPaise: 9_415_00, fullyPaid: false }]);
    const [i1] = await t.db.select().from(loanInstallments).where(and(eq(loanInstallments.loanId, (await loanRow()).id), eq(loanInstallments.n, 1)));
    expect(i1).toMatchObject({ paidPaise: 4_976_00, paidOn: null });
    const [txn] = await t.db.select().from(transactions).where(eq(transactions.txnNo, r.body.txnNo));
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.txnId, txn.id));
    const lines = await t.db.select({ gl: journalLines.glCode, debit: journalLines.debitPaise, credit: journalLines.creditPaise }).from(journalLines).where(eq(journalLines.entryId, entry.id));
    expect(lines).toEqual(expect.arrayContaining([{ gl: 'LATE_FEE_INCOME', debit: 0, credit: 24_00 }]));

    await at('2027-01-10T11:00:00+05:30'); // EMI 1 now 36 days late (its late fee is paid); EMI 2 is 5 days late
    due = (await call('get', `/loans/${LOAN}/due`).expect(200)).body;
    expect(due).toMatchObject({ overdueEmis: 2, lateFeePaise: 0 });
    const item = (await call('get', '/loans?tab=overdue').expect(200)).body.items[0];
    expect(item).toMatchObject({ statusLabel: 'NPA · 36 days', health: { status: 'npa', daysOverdue: 36 } });
    const stats = (await call('get', '/loans/stats').expect(200)).body;
    expect(stats.overdue).toMatchObject({ count: 1, npa: 1 });
    expect(stats.health).toMatchObject({ npa: 1, regular: 0 });
    expect(stats.healthPaise).toEqual({ regular: 0, dueSoon: 0, overdue: 0, npa: 1_97_024_00 });
    expect(stats.tabs).toMatchObject({ active: 1, overdue: 1, all: 1 });
  });

  it('paying from savings; never more than everything owed; only active loans; the right permissions', async () => {
    await at('2026-12-05T11:00:00+05:30');
    const r = await pay(9_415_00, { mode: 'transfer', sourceAccountNo: 'SB-1001' }).expect(201);
    expect(r.body.sourceAccount).toMatchObject({ accountNo: 'SB-1001' });
    const other = await pay(9_415_00, { mode: 'transfer', sourceAccountNo: 'SB-1002' }).expect(400);
    expect(other.body.fieldErrors).toEqual({ sourceAccountNo: "Pick one of the borrower's own savings accounts" });
    const due = (await call('get', `/loans/${LOAN}/due`).expect(200)).body;
    const tooMuch = await pay(due.maxPaise + 100).expect(400);
    expect(tooMuch.body.fieldErrors).toEqual({ amountPaise: `At most ₹${(due.maxPaise / 100).toLocaleString('en-IN')} can be paid on this loan — use foreclosure to close it` });
    expect((await pay(9_415_00, { mode: 'cheque' }).expect(400)).body.fieldErrors).toEqual({ reference: 'Enter the cheque number' });
    const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
    await call('post', `/loans/${LOAN}/emis`, { amountPaise: 9_415_00, mode: 'upi', reference: 'UPI-1' }, await signIn(t, de.username)).expect(403);
    await t.db.update(loans).set({ status: 'closed' }).where(eq(loans.loanNo, LOAN));
    expect((await pay(9_415_00).expect(409)).body.message).toBe(`${LOAN} isn't running.`);
  });

  it('paying everything closes the loan and releases the guarantors’ funds', async () => {
    await at('2026-12-05T11:00:00+05:30');
    expect(await blocked('SB-1002')).toBe(40_000_00);
    const { maxPaise } = (await call('get', `/loans/${LOAN}/due`).expect(200)).body;
    const r = await pay(maxPaise, { mode: 'neft', reference: 'NEFT-0099' }).expect(201);
    expect(r.body).toMatchObject({ closed: true, outstandingAfterPaise: 0 });
    expect(r.body.instalments).toHaveLength(24);
    expect(await loanRow()).toMatchObject({ status: 'closed', closedOn: '2026-12-05', principalOutstandingPaise: 0 });
    expect([await blocked('SB-1002'), await blocked('SB-1003')]).toEqual([0, 0]);
    expect((await t.db.select().from(accountLiens)).every((l) => l.status === 'released')).toBe(true);
    expect((await t.db.select().from(loanGuarantors)).every((g) => g.status === 'released')).toBe(true);
    expect((await call('get', `/loans/${LOAN}`).expect(200)).body.statusLabel).toBe('Closed 5 Dec 2026');
    expect((await call('get', '/loans?tab=closed').expect(200)).body.total).toBe(1);
  });

  it('foreclosure: the payoff quote, then paying it closes the loan', async () => {
    await at('2026-12-05T11:00:00+05:30');
    await pay(9_415_00).expect(201);
    await at('2026-12-20T11:00:00+05:30');
    const q = await call('get', `/loans/${LOAN}/foreclosure`).expect(200);
    // ₹1,92,585 outstanding · 15 days of interest at 1% a month = ₹963 · no late fee · no charge.
    expect(q.body).toEqual({ loanNo: LOAN, principalOutstandingPaise: 1_92_585_00, unpaidInterestPaise: 0, interestAccruedPaise: 963_00, interestDays: 15, lateFeePaise: 0, chargePaise: 0, payoffPaise: 1_93_548_00 });
    const r = await call('post', `/loans/${LOAN}/foreclose`, { mode: 'neft', reference: 'NEFT-7788' }).expect(201);
    expect(r.body).toMatchObject({ amountPaise: 1_93_548_00, closed: true, allocation: { principalPaise: 1_92_585_00, interestPaise: 963_00, lateFeePaise: 0 } });
    expect(await loanRow()).toMatchObject({ status: 'foreclosed', closedOn: '2026-12-20', principalOutstandingPaise: 0 });
    expect(await blocked('SB-1003')).toBe(0);
    expect((await call('get', `/loans/${LOAN}`).expect(200)).body.statusLabel).toBe('Foreclosed');
    await call('get', `/loans/${LOAN}/foreclosure`).expect(409);
  });

  it('repayments: due this month, overdue, received this month; CSV', async () => {
    await at('2026-12-05T11:00:00+05:30');
    expect((await call('get', '/repayments?tab=due').expect(200)).body.items[0]).toMatchObject({ loanNo: LOAN, borrower: { fullName: 'Ramesh Kumar Gupta' }, emiNo: 1, of: 24, dueOn: '2026-12-05', amountPaise: 9_415_00, status: 'due' });
    await pay(9_415_00).expect(201);
    const received = (await call('get', '/repayments?tab=received').expect(200)).body;
    expect(received.items[0]).toMatchObject({ loanNo: LOAN, emiNo: 1, amountPaise: 9_415_00, status: 'received', receivedOn: '2026-12-05', receiptNo: expect.stringMatching(/^RCPT-/) });
    expect(received.totalPaise).toBe(9_415_00);
    expect(received.counts).toEqual({ due: 0, overdue: 0, received: 1 });
    await at('2027-01-12T11:00:00+05:30');
    const overdue = (await call('get', '/repayments?tab=overdue').expect(200)).body;
    expect(overdue.items[0]).toMatchObject({ emiNo: 2, dueOn: '2027-01-05', status: 'overdue', daysOverdue: 7 });
    expect((await call('get', '/repayments?tab=due&q=nobody').expect(200)).body.items).toHaveLength(0);
    const csv = await call('get', '/repayments/export.csv?tab=overdue').expect(200);
    expect(csv.text.split('\n')[0]).toBe('Borrower,Member ID,Loan,EMI,Due on,Amount (₹),Status');
  });

  it('guarantors register, notices to guarantors of overdue loans, and the recovery list', async () => {
    const reg = (await call('get', '/guarantors').expect(200)).body;
    expect(reg.items.map((g: { memberNo: string }) => g.memberNo)).toEqual(['JSV-M-1002', 'JSV-M-1003']);
    expect(reg.items[0]).toMatchObject({ fullName: 'Sunita Devi', guaranteesInUse: 1, maxGuarantees: 3, blockedPaise: 40_000_00, loans: [{ loanNo: LOAN, borrower: 'Ramesh Kumar Gupta' }], status: 'regular' });
    expect((await call('get', '/guarantors/stats').expect(200)).body).toMatchObject({ guarantors: 2, runningGuarantees: 2, fundsBlocked: { paise: 80_000_00, accounts: 2 }, toNotify: 0 });
    expect(reg.counts).toEqual({ all: 2, overdue: 0, not_notified: 0, block_pending: 0 });
    await at('2027-01-10T11:00:00+05:30'); // 36 days overdue: NPA
    const late = (await call('get', '/guarantors?tab=not_notified').expect(200)).body;
    expect(late.items[0]).toMatchObject({ status: 'npa', daysOverdue: 36, notifiedOn: null });
    expect(late.counts).toEqual({ all: 2, overdue: 2, not_notified: 2, block_pending: 0 });
    expect((await call('get', '/guarantors/stats').expect(200)).body.toNotify).toBe(2);
    const n = await call('post', '/guarantors/notify', {}).expect(200);
    expect(n.body).toEqual({ notified: 2, loans: 1 });
    expect(await t.db.select().from(guarantorNotices)).toHaveLength(2);
    expect((await call('get', '/guarantors/stats').expect(200)).body.toNotify).toBe(0);
    const rec = (await call('get', '/recovery').expect(200)).body;
    expect(rec.items[0]).toMatchObject({ loanNo: LOAN, borrower: { fullName: 'Ramesh Kumar Gupta' }, overdueSince: '2026-12-05', daysOverdue: 36, statusLabel: 'NPA · 36 days', guarantors: [{ fullName: 'Sunita Devi' }, { fullName: 'Mohan Lal' }], location: null });
  });

  it('loan transactions with the split of each EMI, and the statement CSV', async () => {
    await at('2026-12-05T11:00:00+05:30');
    await pay(9_415_00).expect(201);
    const { body } = await call('get', `/loans/${LOAN}/transactions`).expect(200);
    expect(body.items.map((x: { label: string }) => x.label)).toEqual(['EMI 1', 'Loan issued']);
    expect(body.items[0]).toMatchObject({ amountPaise: 9_415_00, principalPaise: 7_415_00, interestPaise: 2_000_00, lateFeePaise: 0, balanceAfterPaise: 1_92_585_00 });
    expect(body.totals).toEqual({ receivedPaise: 9_415_00, principalPaise: 7_415_00, interestPaise: 2_000_00, lateFeePaise: 0 });
    const csv = await call('get', `/loans/${LOAN}/statement.csv`).expect(200);
    expect(csv.headers['content-disposition']).toBe(`attachment; filename="statement-${LOAN}-2026-12-05.csv"`);
    expect(csv.text.trim().split('\n')).toHaveLength(3);
  });

  it('an EMI can be reversed by the super admin: the instalment and the outstanding go back', async () => {
    await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    await at('2026-12-05T11:00:00+05:30');
    const r = await pay(9_415_00).expect(201);
    const admin = await signIn(t, 'krishna.v');
    const c = await call('post', '/approvals/challenges', { action: 'txn.reverse', recordId: r.body.txnNo }, admin).expect(201);
    expect(c.body.actionText).toContain('EMI Repayment of ₹9,415');
    await call('post', `/transactions/${r.body.txnNo}/reverse`, { reason: 'Collected on the wrong loan', challengeId: c.body.challengeId, otp: '123456' }, admin).expect(200);
    expect((await loanRow()).principalOutstandingPaise).toBe(2_00_000_00);
    const [i1] = await t.db.select().from(loanInstallments).where(and(eq(loanInstallments.loanId, (await loanRow()).id), eq(loanInstallments.n, 1)));
    expect(i1).toMatchObject({ paidPaise: 0, paidOn: null });
    expect((await call('get', `/loans/${LOAN}/due`, undefined, admin).expect(200)).body.duePaise).toBe(9_415_00);
  });

  it('foreclosing a loan that is behind: the unpaid EMI with its interest and late fee, plus interest to date', async () => {
    await at('2026-12-21T11:00:00+05:30'); // EMI 1 unpaid, 16 days late
    const q = (await call('get', `/loans/${LOAN}/foreclosure`).expect(200)).body;
    // ₹2,00,000 · EMI 1's interest ₹2,000 · 16 days at 1% a month on ₹2,00,000 = ₹1,067 · late fee ₹24 (0.25% of ₹9,415).
    expect(q).toMatchObject({ principalOutstandingPaise: 2_00_000_00, unpaidInterestPaise: 2_000_00, interestAccruedPaise: 1_067_00, interestDays: 16, lateFeePaise: 24_00, payoffPaise: 2_03_091_00 });
    expect((await call('post', `/loans/${LOAN}/foreclose`, { mode: 'cheque' }).expect(400)).body.fieldErrors).toEqual({ reference: 'Enter the cheque number' });
    const r = await call('post', `/loans/${LOAN}/foreclose`, { mode: 'transfer', sourceAccountNo: 'SB-1001' }).expect(201);
    expect(r.body).toMatchObject({ amountPaise: 2_03_091_00, closed: true, allocation: { principalPaise: 2_00_000_00, interestPaise: 3_067_00, lateFeePaise: 24_00 }, sourceAccount: { accountNo: 'SB-1001' } });
    expect((await call('get', `/loans/${LOAN}/transactions`).expect(200)).body.items[0]).toMatchObject({ label: 'Foreclosure', balanceAfterPaise: 0 });
    expect((await call('get', '/recovery').expect(200)).body.items).toEqual([]);
  });

  it('list filters: part-paid EMIs, guarantor tabs (block pending, overdue), scheme and search', async () => {
    const geeta = await factories(t.db, ref).member({ name: 'Geeta Sharma', no: 'JSV-M-1004' });
    await factories(t.db, ref).account(geeta.id, { product: 'SB', balance: 60_000, no: 'SB-1004' });
    await call('post', '/loans', { memberNo: 'JSV-M-1004', schemeCode: 'BUSINESS', purpose: 'Tailoring machine', amountPaise: 50_000_00, tenureMonths: 12, emiDay: 10, guarantors: ['JSV-M-1002', 'JSV-M-1003'], submit: true }).expect(201);
    const pending = (await call('get', '/guarantors?tab=block_pending').expect(200)).body;
    expect(pending.items).toHaveLength(2);
    expect(pending.items[0]).toMatchObject({ memberNo: 'JSV-M-1002', guaranteesInUse: 2, status: 'block_pending', pendingPaise: 10_000_00, guaranteedPaise: 2_50_000_00 });
    expect((await call('get', '/guarantors?scheme=EDUCATION').expect(200)).body.total).toBe(0);
    expect((await call('get', '/guarantors?q=mohan').expect(200)).body.items.map((g: { fullName: string }) => g.fullName)).toEqual(['Mohan Lal']);
    expect((await call('get', '/guarantors?q=geeta').expect(200)).body.total).toBe(2); // the borrower's name finds her guarantors
    expect((await call('get', '/recovery').expect(200)).body.items).toEqual([]);

    await at('2026-12-05T11:00:00+05:30');
    await pay(5_000_00).expect(201);
    expect((await call('get', '/repayments?tab=due&q=ramesh').expect(200)).body.items[0]).toMatchObject({ emiNo: 1, amountPaise: 9_415_00, paidPaise: 5_000_00, status: 'part_paid' });
    const csv = (await call('get', '/repayments/export.csv?tab=due').expect(200)).text;
    expect(csv).toContain('Ramesh Kumar Gupta,JSV-M-1001,LN-2026-0001,1 of 24,2026-12-05,9415,Part paid');

    await at('2026-12-20T11:00:00+05:30');
    const overdue = (await call('get', '/guarantors?tab=overdue').expect(200)).body;
    expect(overdue.items[0]).toMatchObject({ memberNo: 'JSV-M-1002', status: 'overdue', daysOverdue: 15 });
    expect((await call('get', '/guarantors?tab=block_pending').expect(200)).body.total).toBe(2); // still waiting on LN-2026-0002 too
    expect((await call('get', '/guarantors?tab=not_notified').expect(200)).body.total).toBe(0); // overdue, not yet NPA
    expect((await call('post', '/guarantors/notify', {}).expect(200)).body).toEqual({ notified: 0, loans: 0 });
    const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
    await call('get', '/repayments', undefined, await signIn(t, de.username)).expect(403);
  });
});
