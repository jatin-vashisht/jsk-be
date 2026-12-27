import { and, asc, eq, gte } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { accounts } from '../src/modules/accounts/accounts.schema';
import { journalEntries, journalLines, transactions } from '../src/modules/cash/cash.schema';
import { accountLiens, loanInstallments, loans } from '../src/modules/loans/loans.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { limitsNotEnforced } from './helpers/limits';
import { createStaff, signIn } from './helpers/staff';

/**
 * Part-payment and top-up of a running loan (upstream frontend, Dec 2026: `lib/loan.ts`, the loan's
 * Part-payment and Top-up screens). Figures are the frontend's LN-2025-0612 example: ₹1,50,000 at 1.5 % a
 * month for 36 months, EMI ₹5,423, ₹89,072 left after 17 EMIs, EMI 18 due 10 Dec 2026.
 */
describe('Loans: part-payment and top-up', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let cookie: string; // branch manager
  let admin: string; // super admin
  let loanNo: string;
  let guarantors: { memberNo: string }[];

  const call = (method: 'get' | 'post', path: string, body?: object, c = cookie) => {
    const r = t.request()[method](`/api/v1${path}`).set('Cookie', c);
    return body ? r.send(body) : r;
  };
  const loanRow = async () => (await t.db.select().from(loans).where(eq(loans.loanNo, loanNo)))[0];
  const futureRows = async (fromN: number) => t.db.select().from(loanInstallments).where(and(eq(loanInstallments.loanId, (await loanRow()).id), gte(loanInstallments.n, fromN))).orderBy(asc(loanInstallments.n));
  const account = async (no: string) => (await t.db.select().from(accounts).where(eq(accounts.accountNo, no)))[0];
  const linesOf = async (txnNo: string) => {
    const [txn] = await t.db.select().from(transactions).where(eq(transactions.txnNo, txnNo));
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.txnId, txn.id));
    return { txn, lines: await t.db.select({ gl: journalLines.glCode, debit: journalLines.debitPaise, credit: journalLines.creditPaise }).from(journalLines).where(eq(journalLines.entryId, entry.id)) };
  };

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-20T11:00:00+05:30');
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s' });
    await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    cookie = await signIn(t, 'priya.s');
    admin = await signIn(t, 'krishna.v');
    const f = factories(t.db, ref);
    const ramesh = await f.member({ name: 'Ramesh Kumar Gupta' });
    await f.account(ramesh.id, { product: 'SB', balance: 70_000, no: 'SB-1001' });
    const sunita = await f.member({ name: 'Sunita Devi' });
    await f.account(sunita.id, { product: 'SB', balance: 60_000, no: 'SB-1002' });
    const mohan = await f.member({ name: 'Mohan Lal' });
    await f.account(mohan.id, { product: 'SB', balance: 60_000, no: 'SB-1003' });
    const { loan } = await f.loan(ramesh.id, { issuedOn: '2025-06-20', firstDue: '2025-07-10', paidCount: 17, principal: 150_000, months: 36, rateBp: 1800 });
    await f.guarantor(loan.id, sunita.id);
    await f.guarantor(loan.id, mohan.id);
    loanNo = loan.loanNo;
    guarantors = [sunita, mohan];
  });

  describe('part-payment', () => {
    it('the screen: what is owed now, and both choices for an amount', async () => {
      const now = (await call('get', `/loans/${loanNo}/part-payment`).expect(200)).body;
      expect(now).toMatchObject({ loanNo, outstandingPaise: 89_072_00, emiPaise: 5_423_00, monthsLeft: 19, nextEmi: { n: 18, dueDate: '2026-12-10' }, endsOn: '2028-06-10', overdueEmis: 0, options: null });
      expect(now.savings).toEqual({ accountNo: 'SB-1001', availablePaise: 70_000_00 });
      const q = (await call('get', `/loans/${loanNo}/part-payment?amountPaise=${20_000_00}`).expect(200)).body;
      expect(q.options).toEqual({
        reduce_emi: { outstandingAfterPaise: 69_072_00, emiPaise: 4_205_00, monthsLeft: 19, endsOn: '2028-06-10', interestSavedPaise: 3_133_00 },
        reduce_tenure: { outstandingAfterPaise: 69_072_00, emiPaise: 5_423_00, monthsLeft: 15, endsOn: '2028-02-10', interestSavedPaise: 5_795_00 },
      });
    });

    it('reduce EMI: cash receipt, principal only, the rest of the schedule worked out again', async () => {
      const r = await call('post', `/loans/${loanNo}/part-payments`, { amountPaise: 20_000_00, choice: 'reduce_emi', mode: 'cash' }).expect(201);
      expect(r.body).toMatchObject({
        receiptNo: expect.stringMatching(/^RCPT-2026-27-\d{6}$/),
        loanNo,
        amountPaise: 20_000_00,
        choice: 'reduce_emi',
        mode: 'cash',
        outstandingAfterPaise: 69_072_00,
        emiPaise: 4_205_00,
        monthsLeft: 19,
        endsOn: '2028-06-10',
        interestSavedPaise: 3_133_00,
        closed: false,
      });
      expect(await loanRow()).toMatchObject({ principalOutstandingPaise: 69_072_00, emiPaise: 4_205_00, tenureMonths: 36, status: 'active' });
      const rows = await futureRows(18);
      expect(rows).toHaveLength(19);
      expect(rows[0]).toMatchObject({ n: 18, dueDate: '2026-12-10', emiPaise: 4_205_00, principalPaise: 3_169_00, interestPaise: 1_036_00, paidPaise: 0 });
      expect(rows.at(-1)).toMatchObject({ n: 36, dueDate: '2028-06-10' });
      const { txn, lines } = await linesOf(r.body.txnNo);
      expect(txn).toMatchObject({ type: 'part_payment', direction: 'in', mode: 'cash', amountPaise: 20_000_00 });
      expect(lines).toEqual(expect.arrayContaining([{ gl: 'CASH', debit: 20_000_00, credit: 0 }, { gl: 'LOANS', debit: 0, credit: 20_000_00 }]));

      const d = (await call('get', `/loans/${loanNo}`).expect(200)).body;
      expect(d).toMatchObject({ outstandingPaise: 69_072_00, emiPaise: 4_205_00 });
      expect(d.changes).toEqual([expect.objectContaining({ kind: 'part_payment', status: 'done', amountPaise: 20_000_00, choice: 'reduce_emi', receiptNo: r.body.receiptNo, by: expect.objectContaining({ staffNo: expect.any(String) }) })]);
      const items = (await call('get', `/loans/${loanNo}/transactions`).expect(200)).body.items;
      expect(items[0]).toMatchObject({ label: 'Part-payment', amountPaise: 20_000_00, principalPaise: 20_000_00, interestPaise: 0, lateFeePaise: 0 });
      const ledger = (await call('get', '/reports/loan-ledger').expect(200)).body;
      expect(ledger.items).toEqual([expect.objectContaining({ loanNo, partPaidPaise: 20_000_00, outstandingPaise: 69_072_00, sanctionedPaise: 150_000_00, topUpsPaise: 0, emisPaid: 17, emisTotal: 36, statusLabel: 'Regular' })]);
      expect(ledger.totals.partPaidPaise).toBe(20_000_00);
      expect((await call('get', '/reports/loan-ledger?scheme=business').expect(200)).body.items).toEqual([]);
    });

    it('reduce tenure from savings: same EMI, fewer months', async () => {
      const r = await call('post', `/loans/${loanNo}/part-payments`, { amountPaise: 20_000_00, choice: 'reduce_tenure', mode: 'transfer', sourceAccountNo: 'SB-1001' }).expect(201);
      expect(r.body).toMatchObject({ emiPaise: 5_423_00, monthsLeft: 15, endsOn: '2028-02-10', interestSavedPaise: 5_795_00, sourceAccount: { accountNo: 'SB-1001', balanceAfterPaise: 50_000_00 } });
      expect(await loanRow()).toMatchObject({ emiPaise: 5_423_00, tenureMonths: 32 });
      expect(await futureRows(18)).toHaveLength(15);
      expect((await futureRows(32)).at(-1)!.principalPaise).toBeLessThan(5_423_00);
    });

    it('paying the whole outstanding closes the loan and frees the guarantors', async () => {
      const r = await call('post', `/loans/${loanNo}/part-payments`, { amountPaise: 89_072_00, choice: 'reduce_emi', mode: 'neft', reference: 'NEFT-4411' }).expect(201);
      expect(r.body).toMatchObject({ closed: true, outstandingAfterPaise: 0, monthsLeft: 0 });
      expect(await loanRow()).toMatchObject({ status: 'closed', closedOn: '2026-11-20', principalOutstandingPaise: 0 });
      expect(await futureRows(18)).toHaveLength(0);
    });

    it('refuses: more than the outstanding, missing references, overdue EMIs, closed loans, the wrong role; no reversal', async () => {
      const big = await call('post', `/loans/${loanNo}/part-payments`, { amountPaise: 89_073_00, choice: 'reduce_emi', mode: 'cash' }).expect(400);
      expect(big.body.fieldErrors).toEqual({ amountPaise: 'Up to ₹89,072 (the outstanding)' });
      expect((await call('post', `/loans/${loanNo}/part-payments`, { amountPaise: 1_000_00, choice: 'reduce_emi', mode: 'neft' }).expect(400)).body.fieldErrors).toEqual({ reference: 'Enter the UPI / bank reference' });
      expect((await call('post', `/loans/${loanNo}/part-payments`, { amountPaise: 1_000_00, choice: 'sideways', mode: 'cash' }).expect(400)).body.fieldErrors).toHaveProperty('choice');
      const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
      await call('post', `/loans/${loanNo}/part-payments`, { amountPaise: 1_000_00, choice: 'reduce_emi', mode: 'upi', reference: 'UPI-1' }, await signIn(t, de.username)).expect(403);

      const done = await call('post', `/loans/${loanNo}/part-payments`, { amountPaise: 1_000_00, choice: 'reduce_emi', mode: 'cash' }).expect(201);
      const c = await call('post', '/approvals/challenges', { action: 'txn.reverse', recordId: done.body.txnNo }, admin);
      expect([c.status, c.body.code]).toEqual([409, 'REVERSAL_NOT_SUPPORTED']);

      t.clock.set('2026-12-12T11:00:00+05:30'); // EMI 18 (10 Dec) is now unpaid and late
      cookie = await signIn(t, 'priya.s');
      const late = await call('post', `/loans/${loanNo}/part-payments`, { amountPaise: 1_000_00, choice: 'reduce_emi', mode: 'cash' }).expect(409);
      expect(late.body).toMatchObject({ code: 'LOAN_DUES', message: 'Collect the overdue EMI first: a part-payment only goes to the principal.' });
      await t.db.update(loans).set({ status: 'closed' }).where(eq(loans.loanNo, loanNo));
      expect((await call('post', `/loans/${loanNo}/part-payments`, { amountPaise: 1_000_00, choice: 'reduce_emi', mode: 'cash' }).expect(409)).body.code).toBe('LOAN_NOT_RUNNING');
    });
  });

  describe('top-up', () => {
    const request = (body: object = {}, c = cookie) => call('post', `/loans/${loanNo}/top-ups`, { amountPaise: 50_000_00, months: 36, emiDay: 10, purpose: 'Second shop counter', ...body }, c);

    it('the screen: the limit, tenures, guarantors and a quote', async () => {
      const s = (await call('get', `/loans/${loanNo}/top-up?amountPaise=${50_000_00}&months=36&emiDay=10`).expect(200)).body;
      expect(s).toMatchObject({ loanNo, outstandingPaise: 89_072_00, limitPaise: 100_000_00, scheme: { code: 'PERSONAL', tenuresMonths: [12, 18, 24, 36], maxAmountPaise: 300_000_00 }, fee: { bp: 100, minPaise: 250_00 }, overdueEmis: 0, pending: null });
      expect(s.emiDays).toEqual([5, 10, 15, 20]);
      expect(s.quote).toEqual({ principalPaise: 139_072_00, emiPaise: 5_028_00, months: 36, firstDueDate: '2026-12-10', feePaise: 500_00, payoutPaise: 49_500_00, blockEachPaise: 10_000_00, totalInterestPaise: expect.any(Number) });
      expect(s.guarantors).toEqual([
        { memberNo: guarantors[0].memberNo, fullName: 'Sunita Devi', freePaise: 60_000_00, blocks: [{ accountNo: 'SB-1002', amountPaise: 10_000_00 }], ok: true },
        { memberNo: guarantors[1].memberNo, fullName: 'Mohan Lal', freePaise: 60_000_00, blocks: [{ accountNo: 'SB-1003', amountPaise: 10_000_00 }], ok: true },
      ]);
    });

    it('requested by staff, approved by the super admin with a code: guarantors block 20% more, the payout less the fee goes to savings', async () => {
      const req = await request().expect(201);
      expect(req.body).toMatchObject({ id: expect.stringMatching(/^TOP-2026-\d{4}$/), loanNo, status: 'pending', amountPaise: 50_000_00, months: 36, emiDay: 10, firstDueDate: '2026-12-10', purpose: 'Second shop counter', feePaise: 500_00, payoutPaise: 49_500_00, emiPaise: 5_028_00, principalPaise: 139_072_00 });
      expect(req.body.blocks).toHaveLength(2);
      expect((await call('get', `/loans/${loanNo}/top-up`).expect(200)).body.pending).toMatchObject({ id: req.body.id, status: 'pending' });
      expect((await account('SB-1002')).blockedPaise).toBe(0); // nothing is blocked or paid until it is approved

      // Only the super admin may approve.
      expect((await call('post', '/approvals/challenges', { action: 'loan.top_up', recordId: req.body.id }).expect(403)).body.code).toBe('FORBIDDEN');
      const ch = await call('post', '/approvals/challenges', { action: 'loan.top_up', recordId: req.body.id }, admin).expect(201);
      expect(ch.body.actionText).toBe(`Top-up ${loanNo} — Ramesh Kumar Gupta · ₹50,000 more · 36 months`);
      const ok = await call('post', `/loans/${loanNo}/top-ups/${req.body.id}/approve`, { challengeId: ch.body.challengeId, otp: '123456' }, admin).expect(200);
      expect(ok.body).toMatchObject({ id: req.body.id, status: 'approved', voucherNo: expect.stringMatching(/^DSB-2026-27-\d{6}$/), payoutPaise: 49_500_00, feePaise: 500_00, account: { accountNo: 'SB-1001', balanceAfterPaise: 119_500_00 }, principalOutstandingPaise: 139_072_00, emiPaise: 5_028_00, monthsLeft: 36, firstDueDate: '2026-12-10' });

      expect(await loanRow()).toMatchObject({ principalPaise: 200_000_00, principalOutstandingPaise: 139_072_00, emiPaise: 5_028_00, tenureMonths: 53, emiDay: 10 });
      const rows = await futureRows(18);
      expect(rows).toHaveLength(36);
      expect(rows[0]).toMatchObject({ n: 18, dueDate: '2026-12-10', interestPaise: 2_086_00, emiPaise: 5_028_00 });
      expect([(await account('SB-1002')).blockedPaise, (await account('SB-1003')).blockedPaise]).toEqual([10_000_00, 10_000_00]);
      expect(await t.db.select().from(accountLiens).where(eq(accountLiens.loanId, (await loanRow()).id))).toHaveLength(2);
      const { txn, lines } = await linesOf(ok.body.txnNo);
      expect(txn).toMatchObject({ type: 'disbursal', direction: 'out', amountPaise: 50_000_00 });
      expect(lines).toEqual(expect.arrayContaining([{ gl: 'LOANS', debit: 50_000_00, credit: 0 }, { gl: 'SB', debit: 0, credit: 49_500_00 }, { gl: 'FEE_INCOME', debit: 0, credit: 500_00 }]));

      const d = (await call('get', `/loans/${loanNo}`).expect(200)).body;
      expect(d.changes).toEqual([expect.objectContaining({ kind: 'top_up', id: req.body.id, status: 'approved', amountPaise: 50_000_00, months: 36, receiptNo: ok.body.voucherNo })]);
      expect((await call('get', `/loans/${loanNo}/transactions`).expect(200)).body.items[0]).toMatchObject({ label: 'Top-up issued', amountPaise: 50_000_00 });
      expect((await call('get', '/reports/loan-ledger').expect(200)).body.items[0]).toMatchObject({ loanNo, sanctionedPaise: 200_000_00, topUpsPaise: 50_000_00, outstandingPaise: 139_072_00, emisTotal: 53 });
      // Approved once only.
      const again = await call('post', '/approvals/challenges', { action: 'loan.top_up', recordId: req.body.id }, admin);
      expect([again.status, again.body.code]).toEqual([409, 'TOP_UP_NOT_PENDING']);
    });

    it('a new request replaces the pending one; staff can withdraw it', async () => {
      const first = await request().expect(201);
      const second = await request({ amountPaise: 40_000_00, months: 24 }).expect(201);
      const s = (await call('get', `/loans/${loanNo}/top-up`).expect(200)).body;
      expect(s.pending).toMatchObject({ id: second.body.id, amountPaise: 40_000_00 });
      const ch = await call('post', '/approvals/challenges', { action: 'loan.top_up', recordId: first.body.id }, admin);
      expect([ch.status, ch.body.code]).toEqual([409, 'TOP_UP_NOT_PENDING']);
      expect((await call('post', `/loans/${loanNo}/top-ups/${second.body.id}/cancel`).expect(200)).body).toMatchObject({ id: second.body.id, status: 'cancelled' });
      expect((await call('get', `/loans/${loanNo}/top-up`).expect(200)).body.pending).toBeNull();
    });

    it('refuses: over the limit, no purpose, a tenure the scheme lacks, guarantors without free funds, overdue EMIs', async () => {
      const big = await request({ amountPaise: 101_000_00 }).expect(400);
      expect(big.body.fieldErrors).toEqual({ amountPaise: 'Up to ₹1,00,000 more' });
      expect((await request({ purpose: 'x' }).expect(400)).body.fieldErrors).toEqual({ purpose: 'Say what the money is for' });
      expect((await request({ months: 30 }).expect(400)).body.fieldErrors).toEqual({ months: 'Choose 12, 18, 24 or 36 months' });
      await t.db.update(accounts).set({ blockedPaise: 55_000_00 }).where(eq(accounts.accountNo, 'SB-1003'));
      const short = await request().expect(400);
      expect(short.body.fieldErrors).toEqual({ guarantors: 'Mohan Lal has only ₹5,000 free; ₹10,000 more must be blocked' });
      await t.db.update(accounts).set({ blockedPaise: 0 }).where(eq(accounts.accountNo, 'SB-1003'));

      t.clock.set('2026-12-12T11:00:00+05:30');
      cookie = await signIn(t, 'priya.s');
      const late = await request().expect(409);
      expect(late.body).toMatchObject({ code: 'LOAN_DUES', message: 'Collect the overdue EMI before a top-up.' });
    });
  });
});
