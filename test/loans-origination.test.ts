import { and, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { accountLiens } from '../src/modules/loans/loans.schema';
import { accounts } from '../src/modules/accounts/accounts.schema';
import { auditLog } from '../src/modules/audit/audit.schema';
import { journalEntries, journalLines, transactions } from '../src/modules/cash/cash.schema';
import { loanGuarantors, loanInstallments, loans } from '../src/modules/loans/loans.schema';
import { members } from '../src/modules/members/members.schema';
import { loanSchemes } from '../src/modules/settings/settings.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { limitsNotEnforced } from './helpers/limits';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Loan origination (PRD §5.12–5.17, §6.4): apply → guarantors → block funds → approve → issue. */
describe('Loans: application to issue', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let officer: TestStaff;
  let manager: TestStaff;
  let officerCookie: string;
  let managerCookie: string;

  const call = (method: 'get' | 'post' | 'patch', path: string, body?: object, cookie = officerCookie) => {
    const r = t.request()[method](`/api/v1${path}`).set('Cookie', cookie);
    return body ? r.send(body) : r;
  };
  const apply = (extra: object = {}, cookie = officerCookie) =>
    call('post', '/loans', { memberNo: 'JSV-M-1001', schemeCode: 'PERSONAL', purpose: 'Daughter’s wedding', amountPaise: 2_00_000_00, tenureMonths: 24, emiDay: 5, guarantors: ['JSV-M-1002', 'JSV-M-1003'], submit: true, ...extra }, cookie);
  const block = (loanNo: string) =>
    call('post', `/loans/${loanNo}/blocks`, {
      blocks: [
        { memberNo: 'JSV-M-1002', accountNo: 'FD-1002-01', amountPaise: 40_000_00 },
        { memberNo: 'JSV-M-1003', accountNo: 'SB-1003', amountPaise: 30_000_00 },
        { memberNo: 'JSV-M-1003', accountNo: 'CD-1003', amountPaise: 10_000_00 },
      ],
    });
  async function approve(loanNo: string, cookie = managerCookie) {
    const c = await call('post', '/approvals/challenges', { action: 'loan.approve', recordId: loanNo }, cookie);
    if (c.status !== 201) return c;
    return call('post', `/loans/${loanNo}/approve`, { challengeId: c.body.challengeId, otp: '123456' }, cookie);
  }
  const blocked = async (no: string) => (await t.db.select().from(accounts).where(eq(accounts.accountNo, no)))[0].blockedPaise;

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T11:00:00+05:30');
    ref = await resetDb(t.db);
    // Worked out at the old scheme rates (Personal 12 %, Business 11.5 %); the maths doesn't depend on the rate
    // and the society's 1.5 %-a-month default is checked in emi.spec.ts and the settings tests.
    for (const [code, rateBp] of [['PERSONAL', 1200], ['BUSINESS', 1150], ['EDUCATION', 1200], ['HOUSING', 950], ['VEHICLE', 1200], ['EMERGENCY', 1200]] as const) await t.db.update(loanSchemes).set({ rateBp }).where(eq(loanSchemes.code, code));
    await limitsNotEnforced(t.db);
    officer = await createStaff(t.db, ref, { role: 'LOAN_OFFICER', username: 'ravi.k' });
    manager = await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s' });
    officerCookie = await signIn(t, 'ravi.k');
    managerCookie = await signIn(t, 'priya.s');
    const f = factories(t.db, ref);
    const ramesh = await f.member({ name: 'Ramesh Kumar Gupta' });
    await f.account(ramesh.id, { product: 'SB', balance: 50_000, no: 'SB-1001' });
    await f.account(ramesh.id, { product: 'CD', balance: 20_000, no: 'CD-1001' });
    await f.account(ramesh.id, { product: 'SHARE', balance: 100, no: 'SH-1001' });
    const sunita = await f.member({ name: 'Sunita Devi', no: 'JSV-M-1002' });
    await f.account(sunita.id, { product: 'SB', balance: 60_000, no: 'SB-1002' });
    await f.account(sunita.id, { product: 'FD', balance: 1_00_000, no: 'FD-1002-01' });
    const mohan = await f.member({ name: 'Mohan Lal', no: 'JSV-M-1003' });
    await f.account(mohan.id, { product: 'SB', balance: 30_000, no: 'SB-1003' });
    await f.account(mohan.id, { product: 'CD', balance: 20_000, no: 'CD-1003' });
  });

  it('form options: schemes from Society settings, EMI days, the fee, share and guarantor rules', async () => {
    const { body } = await call('get', '/loans/form-options').expect(200);
    expect(body.schemes[0]).toEqual({ code: 'PERSONAL', name: 'Personal', rateBp: 1200, maxAmountPaise: 3_00_000_00, tenuresMonths: [12, 18, 24, 36], guarantorsRequired: 2 });
    expect(body.schemes).toHaveLength(6);
    expect(body).toMatchObject({ emiDays: [5, 10, 15], processingFee: { bp: 100, minPaise: 250_00 }, shareTopUp: { shares: 5, valuePaise: 100_00 }, guarantorBlockPct: 20, maxGuarantees: 3, minAmountPaise: 5_000_00 });
  });

  it('eligibility: deposits, shares, running loans, how much they can borrow, and why not', async () => {
    const { body } = await call('get', '/loans/eligibility/jsv-m-1001').expect(200);
    expect(body).toMatchObject({
      member: { memberNo: 'JSV-M-1001', fullName: 'Ramesh Kumar Gupta', status: 'active', kycStatus: 'verified' },
      savingsPaise: 50_000_00,
      compulsoryPaise: 20_000_00,
      depositsPaise: 70_000_00,
      shares: 1,
      runningLoan: null,
      eligibleUpToPaise: 2_40_000_00,
      problems: [],
    });
    const p = await factories(t.db, ref).member({ name: 'New Member', no: 'JSV-M-1009', status: 'pending_approval', kyc: 'pending' });
    expect((await call('get', '/loans/eligibility/JSV-M-1009').expect(200)).body.problems).toEqual(['Membership is pending approval', 'KYC documents are not verified']);
    expect(p.id).toBeDefined();
    await call('get', '/loans/eligibility/JSV-M-9999').expect(404);
  });

  it('guarantor check: free deposits, guarantees in use, and the reasons someone can’t guarantee', async () => {
    const g = await call('get', '/loans/guarantor-check/JSV-M-1002?borrower=JSV-M-1001&amountPaise=20000000').expect(200);
    expect(g.body).toMatchObject({ member: { memberNo: 'JSV-M-1002', fullName: 'Sunita Devi' }, guaranteesInUse: 0, freePaise: 1_60_000_00, blockPaise: 40_000_00, eligible: true, problem: null });
    expect((await call('get', '/loans/guarantor-check/JSV-M-1001?borrower=JSV-M-1001&amountPaise=20000000').expect(200)).body.problem).toBe("The borrower can't guarantee their own loan");
    const poor = await factories(t.db, ref).member({ name: 'Poor Guarantor', no: 'JSV-M-1004' });
    await factories(t.db, ref).account(poor.id, { product: 'SB', balance: 5_000, no: 'SB-1004' });
    expect((await call('get', '/loans/guarantor-check/JSV-M-1004?borrower=JSV-M-1001&amountPaise=20000000').expect(200)).body).toMatchObject({ eligible: false, problem: 'Only ₹5,000 free in deposits — needs ₹40,000' });
  });

  it('a draft gets a number at once; submitting checks everything and waits for guarantor funds', async () => {
    const d = await apply({ submit: false, purpose: '', guarantors: [] }).expect(201);
    expect(d.body).toMatchObject({ loanNo: 'LN-2026-0001', status: 'draft' });
    const bad = await call('patch', '/loans/LN-2026-0001', { memberNo: 'JSV-M-1001', schemeCode: 'PERSONAL', purpose: '', amountPaise: 2_50_000_00, tenureMonths: 48, emiDay: 5, guarantors: ['JSV-M-1002'], submit: true }).expect(400);
    expect(bad.body.fieldErrors).toEqual({
      purpose: 'Say what the loan is for',
      amountPaise: 'Up to ₹2,40,000 for this member',
      tenureMonths: 'Pick 12, 18, 24 or 36 months',
      guarantors: '2 guarantors are needed',
    });
    const ok = await call('patch', '/loans/LN-2026-0001', { memberNo: 'JSV-M-1001', schemeCode: 'PERSONAL', purpose: 'Daughter’s wedding', amountPaise: 2_00_000_00, tenureMonths: 24, emiDay: 5, guarantors: ['JSV-M-1002', 'JSV-M-1003'], submit: true }).expect(200);
    expect(ok.body).toMatchObject({
      loanNo: 'LN-2026-0001',
      status: 'block_pending',
      rateBp: 1200,
      quote: { emiPaise: 9_415_00, totalInterestPaise: 25_951_00, feePaise: 2_000_00, sharesPaise: 500_00, netPaise: 1_97_500_00 },
      blockPerGuarantorPaise: 40_000_00,
    });
    // A second application while this one runs.
    const second = await apply().expect(409);
    expect(second.body).toMatchObject({ code: 'RUNNING_LOAN', message: 'Ramesh Kumar Gupta already has a running loan (LN-2026-0001). Close it before a new one.' });
    expect((await call('post', '/loans', { memberNo: '', submit: false }).expect(400)).body.fieldErrors).toMatchObject({ memberNo: 'Pick the borrower before saving a draft.' });
    const cashier = await createStaff(t.db, ref, { role: 'CASHIER' });
    await apply({}, await signIn(t, cashier.username)).expect(403);
    await call('patch', '/loans/LN-2026-0001', { memberNo: 'JSV-M-1001', submit: false }).expect(409); // no longer a draft
  });

  it('a guarantor who can’t guarantee is refused by name', async () => {
    const r = await apply({ guarantors: ['JSV-M-1002', 'JSV-M-1001'] }).expect(400);
    expect(r.body.fieldErrors).toEqual({ 'guarantors.1': "The borrower can't guarantee their own loan" });
  });

  it('block funds: 20% per guarantor from accounts they choose; liens hold the money; then pending approval', async () => {
    const { body: loan } = await apply().expect(201);
    const opts = await call('get', `/loans/${loan.loanNo}/block-options`).expect(200);
    expect(opts.body.guarantors[1]).toMatchObject({
      memberNo: 'JSV-M-1003',
      fullName: 'Mohan Lal',
      requiredPaise: 40_000_00,
      blockedPaise: 0,
      accounts: [
        { accountNo: 'CD-1003', product: 'CD', balancePaise: 20_000_00, freePaise: 20_000_00 },
        { accountNo: 'SB-1003', product: 'SB', balancePaise: 30_000_00, freePaise: 30_000_00 },
      ],
    });
    const short = await call('post', `/loans/${loan.loanNo}/blocks`, { blocks: [{ memberNo: 'JSV-M-1002', accountNo: 'FD-1002-01', amountPaise: 40_000_00 }, { memberNo: 'JSV-M-1003', accountNo: 'SB-1003', amountPaise: 30_000_00 }] }).expect(400);
    expect(short.body.fieldErrors).toEqual({ blocks: 'Mohan Lal needs ₹40,000 blocked (₹30,000 given)' });
    const wrong = await call('post', `/loans/${loan.loanNo}/blocks`, {
      blocks: [
        { memberNo: 'JSV-M-1002', accountNo: 'SB-1001', amountPaise: 40_000_00 },
        { memberNo: 'JSV-M-1003', accountNo: 'SB-1003', amountPaise: 40_000_00 },
      ],
    }).expect(400);
    expect(wrong.body.fieldErrors).toEqual({ 'blocks.0.accountNo': "SB-1001 isn't Sunita Devi's account", 'blocks.1.amountPaise': 'Only ₹30,000 is free in SB-1003' });

    const ok = await block(loan.loanNo).expect(200);
    expect(ok.body).toMatchObject({ loanNo: loan.loanNo, status: 'pending_approval', blockedPaise: 80_000_00 });
    expect([await blocked('FD-1002-01'), await blocked('SB-1003'), await blocked('CD-1003')]).toEqual([40_000_00, 30_000_00, 10_000_00]);
    const liens = await t.db.select().from(accountLiens);
    expect(liens).toHaveLength(3);
    expect(liens.every((l) => l.status === 'active')).toBe(true);
    expect((await t.db.select().from(loanGuarantors)).every((g) => g.status === 'blocked')).toBe(true);
    const [audit] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'loan.funds_blocked'));
    expect(audit).toMatchObject({ actorId: officer.id, recordId: loan.loanNo });
    // Blocked money can't be paid out.
    const cashier = await createStaff(t.db, ref, { role: 'CASHIER' });
    const w = await call('post', '/transactions', { kind: 'withdrawal', accountNo: 'SB-1003', amountPaise: 5_000_00, mode: 'cash' }, await signIn(t, cashier.username)).expect(409);
    expect(w.body.message).toBe('Only ₹0 is available in SB-1003 (₹30,000 is blocked as security).');
    await block(loan.loanNo).expect(409); // not waiting for funds any more
  });

  it('approval: branch manager or super admin with an approval code; rejecting releases the funds', async () => {
    const { body: loan } = await apply().expect(201);
    await block(loan.loanNo).expect(200);
    await approve(loan.loanNo, officerCookie).then((r) => expect(r.status).toBe(403));
    const c = await call('post', '/approvals/challenges', { action: 'loan.approve', recordId: loan.loanNo }, managerCookie).expect(201);
    expect(c.body.actionText).toBe(`Approve ${loan.loanNo} — Ramesh Kumar Gupta · ₹2,00,000 · 24 months at 12%`);
    const ok = await call('post', `/loans/${loan.loanNo}/approve`, { challengeId: c.body.challengeId, otp: '123456' }, managerCookie).expect(200);
    expect(ok.body).toMatchObject({ loanNo: loan.loanNo, status: 'ready_to_issue', approvedOn: '2026-11-12', approvedBy: { fullName: manager.fullName } });
    const [audit] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'loan.approved'));
    expect(audit).toMatchObject({ actorId: manager.id, otpVerified: true });
    expect((await call('post', '/approvals/challenges', { action: 'loan.approve', recordId: loan.loanNo }, managerCookie).expect(409)).body.message).toBe(`${loan.loanNo} isn't waiting for approval.`);

    // Another member's loan is rejected: the guarantor's funds are free again.
    const asha = await factories(t.db, ref).member({ name: 'Asha Rani', no: 'JSV-M-1005' });
    await factories(t.db, ref).account(asha.id, { product: 'SB', balance: 40_000, no: 'SB-1005' });
    const { body: l2 } = await apply({ memberNo: 'JSV-M-1005', schemeCode: 'EMERGENCY', amountPaise: 50_000_00, tenureMonths: 12, guarantors: ['JSV-M-1002'] }).expect(201);
    await call('post', `/loans/${l2.loanNo}/blocks`, { blocks: [{ memberNo: 'JSV-M-1002', accountNo: 'SB-1002', amountPaise: 10_000_00 }] }).expect(200);
    expect(await blocked('SB-1002')).toBe(10_000_00);
    await call('post', `/loans/${l2.loanNo}/reject`, { reason: 'no' }, managerCookie).expect(400);
    const rej = await call('post', `/loans/${l2.loanNo}/reject`, { reason: 'Income proof not convincing' }, managerCookie).expect(200);
    expect(rej.body).toMatchObject({ status: 'rejected', reason: 'Income proof not convincing' });
    expect(await blocked('SB-1002')).toBe(0);
    expect((await t.db.select().from(accountLiens).where(eq(accountLiens.loanId, (await t.db.select().from(loans).where(eq(loans.loanNo, l2.loanNo)))[0].id))).every((l) => l.status === 'released')).toBe(true);
    await call('post', `/loans/${l2.loanNo}/reject`, { reason: 'Income proof not convincing' }).expect(403);
  });

  it('issue to savings: fee and shares come out of the loan, the schedule is fixed, the loan is active', async () => {
    const { body: loan } = await apply().expect(201);
    await block(loan.loanNo).expect(200);
    await approve(loan.loanNo).then((r) => expect(r.status).toBe(200));
    const r = await call('post', `/loans/${loan.loanNo}/issue`, { payout: 'savings' }).expect(200);
    expect(r.body).toMatchObject({
      loanNo: loan.loanNo,
      status: 'active',
      voucherNo: 'DSB-2026-27-000001',
      principalPaise: 2_00_000_00,
      feePaise: 2_000_00,
      sharesPaise: 500_00,
      netPaise: 1_97_500_00,
      account: { accountNo: 'SB-1001', balanceAfterPaise: 2_47_500_00 },
      firstDueDate: '2026-12-05',
      emiPaise: 9_415_00,
    });
    const [l] = await t.db.select().from(loans).where(eq(loans.loanNo, loan.loanNo));
    expect(l).toMatchObject({ status: 'active', issuedOn: '2026-11-12', principalOutstandingPaise: 2_00_000_00, feePaise: 2_000_00, sharesPaise: 500_00, payoutMode: 'savings', issuedByStaffId: officer.id });
    const inst = await t.db.select().from(loanInstallments).where(eq(loanInstallments.loanId, l.id));
    expect(inst).toHaveLength(24);
    expect(inst.reduce((s, i) => s + i.principalPaise, 0)).toBe(2_00_000_00);
    const sh = (await t.db.select().from(accounts).where(eq(accounts.accountNo, 'SH-1001')))[0];
    expect(sh.balancePaise).toBe(600_00);
    const [txn] = await t.db.select().from(transactions).where(and(eq(transactions.loanId, l.id), eq(transactions.type, 'disbursal')));
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.txnId, txn.id));
    const lines = await t.db.select({ gl: journalLines.glCode, debit: journalLines.debitPaise, credit: journalLines.creditPaise }).from(journalLines).where(eq(journalLines.entryId, entry.id));
    expect(lines).toEqual(
      expect.arrayContaining([
        { gl: 'LOANS', debit: 2_00_000_00, credit: 0 },
        { gl: 'SB', debit: 0, credit: 1_97_500_00 },
        { gl: 'FEE_INCOME', debit: 0, credit: 2_000_00 },
        { gl: 'SHARE', debit: 0, credit: 500_00 },
      ]),
    );
    expect(lines).toHaveLength(4);
    await call('post', `/loans/${loan.loanNo}/issue`, { payout: 'savings' }).expect(409);
    // The member register now shows the running loan.
    const prof = await call('get', '/members/JSV-M-1001').expect(200);
    expect(prof.body.loans[0]).toMatchObject({ loanNo: loan.loanNo, status: 'active', outstandingPaise: 2_00_000_00 });
    expect((await t.db.select().from(members).where(eq(members.memberNo, 'JSV-M-1001')))[0].status).toBe('active');
  });

  it('issue by NEFT needs a reference; cash is capped at ₹20,000; no savings account means no credit to savings', async () => {
    const asha = await factories(t.db, ref).member({ name: 'Asha Rani', no: 'JSV-M-1005' });
    await factories(t.db, ref).account(asha.id, { product: 'CD', balance: 40_000, no: 'CD-1005' });
    const { body: l } = await apply({ memberNo: 'JSV-M-1005', schemeCode: 'EMERGENCY', amountPaise: 50_000_00, tenureMonths: 12, emiDay: 15, guarantors: ['JSV-M-1002'] }).expect(201);
    await call('post', `/loans/${l.loanNo}/blocks`, { blocks: [{ memberNo: 'JSV-M-1002', accountNo: 'SB-1002', amountPaise: 10_000_00 }] }).expect(200);
    await approve(l.loanNo).then((r) => expect(r.status).toBe(200));
    expect((await call('post', `/loans/${l.loanNo}/issue`, { payout: 'savings' }).expect(400)).body.fieldErrors).toEqual({ payout: 'Asha Rani has no savings account: open one, or pay by NEFT' });
    expect((await call('post', `/loans/${l.loanNo}/issue`, { payout: 'cash' }).expect(400)).body.fieldErrors).toEqual({ payout: 'Cash payouts above ₹20,000 must be paid by transfer or NEFT' });
    expect((await call('post', `/loans/${l.loanNo}/issue`, { payout: 'neft' }).expect(400)).body.fieldErrors).toEqual({ reference: 'Enter the UPI / bank reference' });
    const r = await call('post', `/loans/${l.loanNo}/issue`, { payout: 'neft', reference: 'NEFT-778812' }).expect(200);
    expect(r.body).toMatchObject({ netPaise: 49_000_00, account: null, firstDueDate: '2026-12-15' }); // ₹50,000 − fee ₹500 (1%) − shares ₹500
  });

  it('register: tabs, counts, search; detail with terms, guarantors, schedule and activity', async () => {
    const { body: loan } = await apply().expect(201);
    await block(loan.loanNo).expect(200);
    const asha = await factories(t.db, ref).member({ name: 'Asha Rani', no: 'JSV-M-1005' });
    await factories(t.db, ref).account(asha.id, { product: 'SB', balance: 40_000, no: 'SB-1005' });
    await apply({ memberNo: 'JSV-M-1005', schemeCode: 'EMERGENCY', amountPaise: 50_000_00, tenureMonths: 12, guarantors: ['JSV-M-1002'], submit: false }).expect(201);

    const all = await call('get', '/loans?tab=all').expect(200);
    expect(all.body.total).toBe(2);
    expect(all.body.items.find((x: { loanNo: string }) => x.loanNo === loan.loanNo)).toMatchObject({
      borrower: { memberNo: 'JSV-M-1001', fullName: 'Ramesh Kumar Gupta', mobile: expect.any(String) },
      scheme: { code: 'PERSONAL', name: 'Personal' },
      amountPaise: 2_00_000_00,
      emiPaise: 9_415_00,
      outstandingPaise: 0,
      nextDue: null,
      status: 'pending_approval',
      statusLabel: 'Pending approval',
    });
    expect((await call('get', '/loans?tab=pending_approval').expect(200)).body.total).toBe(1);
    expect((await call('get', '/loans?tab=pending').expect(200)).body.items.map((x: { status: string }) => x.status)).toEqual(['pending_approval']); // block pending + pending approval
    expect((await call('get', '/loans?tab=draft').expect(200)).body.items[0]).toMatchObject({ status: 'draft', statusLabel: 'Draft' });
    expect((await call('get', '/loans?q=asha').expect(200)).body.total).toBe(1);
    const stats = await call('get', '/loans/stats').expect(200);
    expect(stats.body).toMatchObject({ pendingApproval: { count: 1, paise: 2_00_000_00 }, readyToIssue: { count: 0, paise: 0 }, outstanding: { count: 0, paise: 0 } });
    expect(stats.body.tabs).toEqual({ all: 2, draft: 1, pending: 1, block_pending: 0, pending_approval: 1, ready_to_issue: 0, active: 0, overdue: 0, closed: 0, rejected: 0 });
    expect(stats.body.healthPaise).toEqual({ regular: 0, dueSoon: 0, overdue: 0, npa: 0 });
    const csv = await call('get', '/loans/export.csv?tab=all&q=asha').expect(200);
    expect(csv.headers['content-disposition']).toBe('attachment; filename="loans-2026-11-12.csv"');
    const lines = csv.text.trim().split('\n');
    expect(lines[0]).toBe('Loan no.,Member ID,Borrower,Scheme,Amount (₹),Rate %,Tenure (months),EMI (₹),Outstanding (₹),Next due,Status');
    expect(lines.slice(1)).toEqual([expect.stringMatching(/^LN-2026-\d{4},JSV-M-1005,Asha Rani,Emergency,50000,12,12,\d+,0,,Draft$/)]);

    const d = await call('get', `/loans/${loan.loanNo}`).expect(200);
    expect(d.body).toMatchObject({
      loanNo: loan.loanNo,
      status: 'pending_approval',
      purpose: 'Daughter’s wedding',
      scheme: { code: 'PERSONAL', name: 'Personal' },
      rateBp: 1200,
      tenureMonths: 24,
      emiDay: 5,
      quote: { emiPaise: 9_415_00, feePaise: 2_000_00 },
      guarantors: [
        { memberNo: 'JSV-M-1002', fullName: 'Sunita Devi', requiredPaise: 40_000_00, blockedPaise: 40_000_00, status: 'blocked', blocks: [{ accountNo: 'FD-1002-01', amountPaise: 40_000_00 }] },
        { memberNo: 'JSV-M-1003', fullName: 'Mohan Lal', requiredPaise: 40_000_00, blockedPaise: 40_000_00, status: 'blocked' },
      ],
      schedule: expect.arrayContaining([expect.objectContaining({ n: 1, status: 'projected' })]),
    });
    expect(d.body.activity.map((a: { action: string }) => a.action)).toEqual(['loan.applied', 'loan.funds_blocked']);
    await call('get', '/loans/LN-2026-9999').expect(404);
  });
});
