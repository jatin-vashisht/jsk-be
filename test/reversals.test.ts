import { and, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { accounts } from '../src/modules/accounts/accounts.schema';
import { auditLog } from '../src/modules/audit/audit.schema';
import { journalEntries, journalLines, transactions } from '../src/modules/cash/cash.schema';
import { PostingService } from '../src/modules/cash/posting.service';
import { members } from '../src/modules/members/members.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { limitsNotEnforced } from './helpers/limits';
import { factories } from './helpers/factories';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Reverse an entry (PRD §5.20, §6.5 step 6): a contra entry with a reason and the super admin's code. */
describe('Reversals', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: TestStaff;
  let cashierCookie: string;
  let adminCookie: string;

  const post = (path: string, body: object, cookie = cashierCookie) => t.request().post(`/api/v1${path}`).set('Cookie', cookie).send(body);
  const challenge = (recordId: string, cookie = adminCookie) => post('/approvals/challenges', { action: 'txn.reverse', recordId }, cookie);
  async function reverse(txnNo: string, reason = 'Posted to the wrong member', cookie = adminCookie) {
    const c = await challenge(txnNo, cookie);
    if (c.status !== 201) return c;
    return post(`/transactions/${txnNo}/reverse`, { reason, challengeId: c.body.challengeId, otp: '123456' }, cookie);
  }
  const balance = async (no: string) => (await t.db.select().from(accounts).where(eq(accounts.accountNo, no)))[0].balancePaise;
  const txn = async (txnNo: string) => (await t.db.select().from(transactions).where(eq(transactions.txnNo, txnNo)))[0];

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    cashierCookie = await signIn(t, 'meena.k');
    adminCookie = await signIn(t, 'krishna.v');
    await factories(t.db, ref).member({ name: 'Ramesh Kumar Gupta' });
    await post('/accounts', { memberNo: '101001', product: 'SB', openingDepositPaise: 10_000_00, mode: 'cash' }).expect(201); // TXN-200001
    await post('/transactions', { kind: 'deposit', accountNo: 'SB-1001', amountPaise: 5_000_00, mode: 'upi', reference: 'UPI-1234' }).expect(201); // TXN-200002
    await post('/transactions', { kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 2_000_00, mode: 'cash' }).expect(201); // TXN-200003
  });

  it('the super admin reverses a deposit: contra entry, balance back, original marked reversed, shown in the passbook', async () => {
    const c = await challenge('TXN-200002').expect(201);
    expect(c.body).toMatchObject({ action: 'txn.reverse', recordId: 'TXN-200002', amountPaise: 5_000_00, actionText: 'Reverse TXN-200002 (RCPT-2026-27-000002): Savings Deposit of ₹5,000 for Ramesh Kumar Gupta' });
    const r = await post('/transactions/TXN-200002/reverse', { reason: 'Posted to the wrong member', challengeId: c.body.challengeId, otp: '123456' }, adminCookie).expect(200);
    expect(r.body).toEqual({
      reversalReceiptNo: 'REV-2026-27-000001',
      reason: 'Posted to the wrong member',
      reversed: [{ txnNo: 'TXN-200002', reversalTxnNo: 'TXN-200004', amountPaise: 5_000_00, accountNo: 'SB-1001' }],
      accounts: [{ accountNo: 'SB-1001', balanceAfterPaise: 8_000_00 }],
    });
    expect(await balance('SB-1001')).toBe(8_000_00);

    const original = await txn('TXN-200002');
    expect(original).toMatchObject({ status: 'reversed', statusReason: 'Posted to the wrong member' });
    const contra = await txn('TXN-200004');
    expect(contra).toMatchObject({ type: 'reversal', direction: 'out', amountPaise: 5_000_00, mode: 'upi', status: 'completed', reversalOfTxnId: original.id, receiptNo: 'REV-2026-27-000001', remarks: 'Posted to the wrong member' });
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.txnId, contra.id));
    const lines = await t.db.select({ gl: journalLines.glCode, debit: journalLines.debitPaise, credit: journalLines.creditPaise }).from(journalLines).where(eq(journalLines.entryId, entry.id));
    expect(lines).toEqual(expect.arrayContaining([{ gl: 'SB', debit: 5_000_00, credit: 0 }, { gl: 'BANK', debit: 0, credit: 5_000_00 }]));
    const [audit] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'txn.reversed'));
    expect(audit).toMatchObject({ actorId: admin.id, recordId: 'TXN-200002', otpVerified: true, reason: 'Posted to the wrong member' });

    const pb = await t.request().get('/api/v1/accounts/SB-1001/passbook?period=all').set('Cookie', adminCookie).expect(200);
    expect(pb.body.rows.at(-1)).toMatchObject({ txnNo: 'TXN-200004', particulars: 'Reversal of TXN-200002 · Posted to the wrong member', debitPaise: 5_000_00, balancePaise: 8_000_00 });
    expect(pb.body.closingBalancePaise).toBe(8_000_00);

    const again = await challenge('TXN-200002').expect(409);
    expect(again.body).toMatchObject({ code: 'NOT_REVERSIBLE', message: 'TXN-200002 has already been reversed.' });

    // Both entries link to each other; both receipts can be reprinted.
    const get = (path: string) => t.request().get(`/api/v1${path}`).set('Cookie', cashierCookie).expect(200);
    expect((await get('/transactions/TXN-200002')).body).toMatchObject({ status: 'reversed', statusReason: 'Posted to the wrong member', reversedBy: { txnNo: 'TXN-200004', receiptNo: 'REV-2026-27-000001', reason: 'Posted to the wrong member', by: admin.fullName } });
    expect((await get('/transactions/TXN-200004')).body).toMatchObject({ type: 'reversal', typeLabel: 'Reversal', reversal: { ofTxnNo: 'TXN-200002' } });
    expect((await get('/receipts/RCPT-2026-27-000002')).body).toMatchObject({ kind: 'receipt', status: 'reversed' });
    expect((await get('/receipts/REV-2026-27-000001')).body).toMatchObject({ kind: 'reversal', totalPaise: 5_000_00, remarks: 'Posted to the wrong member', lines: [{ txnNo: 'TXN-200004', label: 'Reversal of TXN-200002 · Posted to the wrong member', accountNo: 'SB-1001' }] });
  });

  it('a closed account, or a receipt holding an entry that cannot be reversed, stops the reversal', async () => {
    const [sb] = await t.db.select().from(accounts).where(eq(accounts.accountNo, 'SB-1001'));
    await t.db.update(accounts).set({ status: 'closed' }).where(eq(accounts.id, sb.id));
    expect((await reverse('TXN-200002')).body).toMatchObject({ code: 'ACCOUNT_CLOSED', message: 'SB-1001 is closed.' });
    await t.db.update(accounts).set({ status: 'active' }).where(eq(accounts.id, sb.id));

    const original = await txn('TXN-200002');
    await t.db.insert(transactions).values({ txnNo: 'TXN-300002', receiptNo: original.receiptNo, businessDate: original.businessDate, type: 'interest', mode: 'system', amountPaise: 10_00, direction: 'in', memberId: sb.memberId, accountId: sb.id, branchId: ref.branches.HO });
    const mixed = await challenge('TXN-200002').expect(409);
    expect(mixed.body.code).toBe('REVERSAL_NOT_SUPPORTED');

    // The same checks inside the PostingService itself (not reachable through the API, which checks first).
    const svc = t.app.get(PostingService);
    const actor = { staffId: admin.id, branchId: ref.branches.HO, name: admin.fullName, role: 'SUPER_ADMIN' };
    await expect(svc.reverse('TXN-999999', 'No such entry', actor, {})).rejects.toMatchObject({ status: 404 });
    await expect(svc.reverse('TXN-300002', 'Interest entry', actor, {})).rejects.toMatchObject({ response: { code: 'REVERSAL_NOT_SUPPORTED' } });
    await expect(svc.reverse('TXN-200002', 'Mixed receipt', actor, {})).rejects.toMatchObject({ response: { code: 'REVERSAL_NOT_SUPPORTED' } });
    expect((await txn('TXN-200002')).status).toBe('completed');
  });

  it('reversing a withdrawal puts the money back', async () => {
    await reverse('TXN-200003').then((r) => expect(r.status).toBe(200));
    expect(await balance('SB-1001')).toBe(15_000_00);
    const contra = await txn('TXN-200004');
    expect(contra).toMatchObject({ type: 'reversal', direction: 'in', mode: 'cash' });
  });

  it("a deposit whose money has been paid out since can't be reversed", async () => {
    await post('/transactions', { kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 9_000_00, mode: 'cheque', reference: '000123' }).expect(201); // 4,000 left
    const r = await reverse('TXN-200002');
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'INSUFFICIENT_FUNDS', message: 'Only ₹4,000 is available in SB-1001.' });
    expect((await txn('TXN-200002')).status).toBe('completed');
  });

  it('a registration-fees receipt is reversed as a whole, and the fees can then be collected again', async () => {
    const m = await factories(t.db, ref).member({ name: 'Sunita Devi', no: '101002', status: 'pending_approval', kyc: 'pending' });
    // Typed at registration: fee ₹100, monthly deposit ₹100 (savings), first CD ₹500, passbook ₹50 → 4 lines on one receipt.
    await t.db.update(members).set({ registrationFeePaise: 100_00, monthlyDepositPaise: 100_00, firstCompulsoryDepositPaise: 500_00, passbookFeePaise: 50_00 }).where(eq(members.id, m.id));
    const fees = await post('/members/101002/fees', { mode: 'cash' }).expect(201);
    const [feeTxn] = await t.db.select().from(transactions).where(and(eq(transactions.receiptNo, fees.body.receiptNo), eq(transactions.type, 'fee')));
    const c = await challenge(feeTxn.txnNo).expect(201);
    expect(c.body).toMatchObject({ amountPaise: 750_00, actionText: `Reverse receipt ${fees.body.receiptNo}: 4 entries, ₹750 for Sunita Devi` });
    const r = await post(`/transactions/${feeTxn.txnNo}/reverse`, { reason: 'Collected twice by mistake', challengeId: c.body.challengeId, otp: '123456' }, adminCookie).expect(200);
    expect(r.body.reversed).toHaveLength(4);
    expect(r.body.accounts).toEqual(expect.arrayContaining([{ accountNo: 'CD-1002', balanceAfterPaise: 0 }, { accountNo: 'SB-1002', balanceAfterPaise: 0 }]));
    const onReceipt = await t.db.select().from(transactions).where(eq(transactions.receiptNo, fees.body.receiptNo));
    expect(onReceipt.every((x) => x.status === 'reversed')).toBe(true);
    expect((await t.db.select().from(members).where(eq(members.id, m.id)))[0].feesReceiptNo).toBeNull();
    await post('/members/101002/fees', { mode: 'cash' }).expect(201);
  });

  it("only the super admin; a reason of 5+ characters; pending, loan and reversal entries can't be reversed", async () => {
    const manager = await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s' });
    await challenge('TXN-200002', await signIn(t, 'priya.s')).expect(403);
    expect(manager.id).toBeDefined();
    const c = await challenge('TXN-200002').expect(201);
    const short = await post('/transactions/TXN-200002/reverse', { reason: 'oops', challengeId: c.body.challengeId, otp: '123456' }, adminCookie).expect(400);
    expect(short.body.fieldErrors).toEqual({ reason: 'Give a reason (at least 5 characters) for the audit log.' });

    await reverse('TXN-200002').then((r) => expect(r.status).toBe(200)); // TXN-200004 is the reversal
    const ofReversal = await challenge('TXN-200004').expect(409);
    expect(ofReversal.body).toMatchObject({ code: 'NOT_REVERSIBLE', message: "A reversal can't itself be reversed." });

    await t.db.update(accounts).set({ balancePaise: 1_00_000_00 }).where(eq(accounts.accountNo, 'SB-1001'));
    await post('/transactions', { kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 60_000_00, mode: 'neft', reference: 'NEFT-1' }).expect(202); // TXN-200005, pending
    const pending = await challenge('TXN-200005').expect(409);
    expect(pending.body).toMatchObject({ code: 'NOT_REVERSIBLE', message: 'Only completed entries can be reversed.' });

    const [sb] = await t.db.select().from(accounts).where(eq(accounts.accountNo, 'SB-1001'));
    await t.db.insert(transactions).values({ txnNo: 'TXN-300001', businessDate: '2026-11-12', type: 'interest', mode: 'system', amountPaise: 100_00, direction: 'in', memberId: sb.memberId, accountId: sb.id, branchId: ref.branches.HO });
    const interest = await challenge('TXN-300001').expect(409);
    expect(interest.body).toMatchObject({ code: 'REVERSAL_NOT_SUPPORTED', message: "Interest, loan disbursal, top-up and part-payment entries can't be reversed here yet." });
    await challenge('TXN-999999').expect(404);
  });
});
