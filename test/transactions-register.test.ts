import { eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { auditLog } from '../src/modules/audit/audit.schema';
import { transactions } from '../src/modules/cash/cash.schema';
import { members } from '../src/modules/members/members.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { limitsNotEnforced } from './helpers/limits';
import { factories } from './helpers/factories';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Transactions register (PRD §5.24), entry details and receipt reprint. */
describe('Transactions register and receipts', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let cashier: TestStaff;
  let cookie: string;

  const get = (path: string, c = cookie) => t.request().get(`/api/v1${path}`).set('Cookie', c);
  const post = (path: string, body: object) => t.request().post(`/api/v1${path}`).set('Cookie', cookie).send(body);
  const nos = (body: { items: { txnNo: string }[] }) => body.items.map((i) => i.txnNo);

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k', branch: 'BADLI' });
    await factories(t.db, ref).member({ name: 'Ramesh Kumar Gupta' });
    const sunita = await factories(t.db, ref).member({ name: 'Sunita Devi', no: '101002', status: 'pending_approval', kyc: 'pending' });
    // The registration receipt as typed on the form: fee ₹100, monthly deposit ₹100 (savings), first CD ₹500, passbook ₹50.
    await t.db.update(members).set({ registrationFeePaise: 100_00, monthlyDepositPaise: 100_00, firstCompulsoryDepositPaise: 500_00, passbookFeePaise: 50_00 }).where(eq(members.id, sunita.id));
    t.clock.set('2026-10-01T11:00:00+05:30');
    cookie = await signIn(t, 'meena.k');
    await post('/accounts', { memberNo: '101001', product: 'SB', openingDepositPaise: 80_000_00, mode: 'cheque', reference: '000111' }).expect(201); // TXN-200001 (October)
    t.clock.set('2026-11-12T11:00:00+05:30');
    cookie = await signIn(t, 'meena.k');
    await post('/transactions', { kind: 'deposit', accountNo: 'SB-1001', amountPaise: 2_000_00, mode: 'upi', reference: 'UPI-445566' }).expect(201); // TXN-200002
    await post('/transactions', { kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 1_000_00, mode: 'cash', remarks: 'Household' }).expect(201); // TXN-200003
    await post('/members/101002/fees', { mode: 'cash' }).expect(201); // TXN-200004…7 on RCPT-2026-27-000003
    await post('/transactions', { kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 60_000_00, mode: 'neft', reference: 'NEFT-0099' }).expect(202); // TXN-200008, pending
  });

  it('lists entries newest first with member, account, who posted it, and the net of the completed ones', async () => {
    const { body } = await get('/transactions?period=all').expect(200);
    expect(body.total).toBe(8);
    expect(nos(body)).toEqual(['TXN-200008', 'TXN-200007', 'TXN-200006', 'TXN-200005', 'TXN-200004', 'TXN-200003', 'TXN-200002', 'TXN-200001']);
    expect(body.items[0]).toEqual({
      txnNo: 'TXN-200008',
      receiptNo: null,
      postedAt: '2026-11-12T05:30:00.000Z',
      businessDate: '2026-11-12',
      type: 'withdrawal',
      typeLabel: 'Withdrawal',
      mode: 'neft',
      reference: 'NEFT-0099',
      remarks: null,
      amountPaise: 60_000_00,
      direction: 'out',
      status: 'pending_countersign',
      statusLabel: 'Awaiting countersign',
      member: { memberNo: '101001', fullName: 'Ramesh Kumar Gupta' },
      account: { accountNo: 'SB-1001', product: 'SB' },
      loanNo: null,
      postedBy: { staffNo: cashier.staffNo, fullName: cashier.fullName, role: 'Cashier' },
      branch: { name: 'Badli Branch' },
    });
    expect(body.items.find((i: { txnNo: string }) => i.txnNo === 'TXN-200005')).toMatchObject({ type: 'deposit', account: { accountNo: 'SB-1002', product: 'SB' }, receiptNo: 'RCPT-2026-27-000003' });
    // 80,000 + 2,000 − 1,000 + 750 (fees); the pending withdrawal isn't money yet.
    expect(body.netPaise).toBe(81_750_00);
    expect((await get('/transactions?period=all&page=2&pageSize=10').expect(200)).body.items).toHaveLength(0);
  });

  it('filters: period, type, mode, status, and search by txn / receipt / account / member', async () => {
    expect((await get('/transactions').expect(200)).body.total).toBe(7); // default: last 30 days
    expect((await get('/transactions?period=today').expect(200)).body.total).toBe(7);
    expect((await get('/transactions?period=7d').expect(200)).body.total).toBe(7);
    const typed = async (type: string) => (await get(`/transactions?period=all&type=${type}`).expect(200)).body.total;
    expect([await typed('deposit'), await typed('withdrawal'), await typed('fee'), await typed('share'), await typed('emi')]).toEqual([4, 2, 2, 0, 0]);
    const moded = async (mode: string) => (await get(`/transactions?period=all&mode=${mode}`).expect(200)).body.total;
    expect([await moded('cash'), await moded('upi'), await moded('cheque'), await moded('neft')]).toEqual([5, 1, 1, 1]);
    const status = async (s: string) => (await get(`/transactions?period=all&status=${s}`).expect(200)).body;
    expect((await status('pending')).total).toBe(1);
    expect((await status('completed')).total).toBe(7);
    expect((await status('failed')).total).toBe(0);
    const q = async (s: string) => (await get(`/transactions?period=all&q=${encodeURIComponent(s)}`).expect(200)).body.total;
    expect(await q('RCPT-2026-27-000003')).toBe(4);
    expect(await q('txn-200002')).toBe(1);
    expect(await q('sb-1001')).toBe(4);
    expect(await q('sunita')).toBe(4);
    expect(await q('101001')).toBe(4);
    expect(await q('NEFT-0099')).toBe(1);
    expect(await q('100%')).toBe(0);
    const net = await get('/transactions?period=all&type=withdrawal').expect(200);
    expect(net.body.netPaise).toBe(-1_000_00);
  });

  it('KPIs for the last 30 days: collections, payouts, net inflow, needs attention', async () => {
    const { body } = await get('/transactions/stats').expect(200);
    expect(body).toEqual({
      from: '2026-10-14',
      to: '2026-11-12',
      collections: { paise: 2_750_00, count: 5 },
      payouts: { paise: 1_000_00, count: 1 },
      net: { paise: 1_750_00, completed: 6 },
      needsAttention: { pending: 1, failed: 0 },
    });
  });

  it('an entry in detail: ledger lines, the other lines on its receipt', async () => {
    const { body } = await get('/transactions/TXN-200002').expect(200);
    expect(body).toMatchObject({ txnNo: 'TXN-200002', receiptNo: 'RCPT-2026-27-000002', type: 'deposit', status: 'completed', countersign: null, reversal: null, reversedBy: null });
    expect(body.journal).toEqual([
      { glCode: 'BANK', glName: 'Bank account', accountNo: null, debitPaise: 2_000_00, creditPaise: 0 },
      { glCode: 'SB', glName: 'Member savings', accountNo: 'SB-1001', debitPaise: 0, creditPaise: 2_000_00 },
    ]);
    const fee = await get('/transactions/TXN-200004').expect(200);
    expect(fee.body.receiptLines.map((l: { txnNo: string }) => l.txnNo)).toEqual(['TXN-200004', 'TXN-200005', 'TXN-200006', 'TXN-200007']);
    const pending = await get('/transactions/TXN-200008').expect(200);
    expect(pending.body).toMatchObject({ status: 'pending_countersign', journal: [], countersign: null });
    await get('/transactions/TXN-999999').expect(404);
  });

  it('reprints a receipt (every line, marked duplicate) and a voucher; the reprint is logged', async () => {
    const { body } = await get('/receipts/RCPT-2026-27-000003').expect(200);
    expect(body).toMatchObject({
      receiptNo: 'RCPT-2026-27-000003',
      kind: 'receipt',
      duplicate: true,
      status: 'completed',
      mode: 'cash',
      member: { memberNo: '101002', fullName: 'Sunita Devi' },
      totalPaise: 750_00,
      postedBy: { fullName: cashier.fullName },
      branch: { name: 'Badli Branch' },
    });
    expect(body.lines.map((l: { label: string; amountPaise: number; accountNo: string | null }) => [l.label, l.accountNo, l.amountPaise])).toEqual([
      ['Registration fee · 101002', null, 100_00],
      ['Monthly deposit · 101002', 'SB-1002', 100_00],
      ['First compulsory deposit · 101002', 'CD-1002', 500_00],
      ['Passbook & ID card · 101002', null, 50_00],
    ]);
    const [audit] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'receipt.reprinted'));
    expect(audit).toMatchObject({ actorId: cashier.id, recordId: 'RCPT-2026-27-000003' });
    const voucher = await get('/receipts/pay-2026-27-000001').expect(200);
    expect(voucher.body).toMatchObject({ kind: 'voucher', totalPaise: 1_000_00, remarks: 'Household', lines: [{ txnNo: 'TXN-200003', accountNo: 'SB-1001' }] });
    await get('/receipts/RCPT-2026-27-999999').expect(404);
  });

  it('exports the filtered register as CSV', async () => {
    const res = await get('/transactions/export.csv?period=all&type=withdrawal').expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="transactions-2026-11-12.csv"');
    const lines = res.text.trim().split('\n');
    expect(lines[0]).toBe('Date,Time,Txn ID,Receipt,Type,Member A/c,Member,Account / loan,Mode,Reference,Amount (₹),Status,Posted by');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe(`2026-11-12,11:00 AM,TXN-200003,PAY-2026-27-000001,Withdrawal,101001,Ramesh Kumar Gupta,SB-1001,cash,,-1000,Paid out,${cashier.fullName}`);
  });

  it('a countersigned withdrawal shows who countersigned it; system entries have no member or staff', async () => {
    await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s' });
    const manager = await signIn(t, 'priya.s');
    const c = await t.request().post('/api/v1/approvals/challenges').set('Cookie', manager).send({ action: 'txn.countersign', recordId: 'TXN-200008' }).expect(201);
    await t.request().post('/api/v1/transactions/TXN-200008/countersign').set('Cookie', manager).send({ challengeId: c.body.challengeId, otp: '123456' }).expect(200);
    const d = await get('/transactions/TXN-200008').expect(200);
    expect(d.body).toMatchObject({ status: 'completed', statusLabel: 'Paid out', receiptNo: 'PAY-2026-27-000002', countersign: { at: '2026-11-12T05:30:00.000Z', by: { fullName: expect.stringContaining('BRANCH_MANAGER') } } });
    expect(d.body.journal).toHaveLength(2);
    const v = await get('/receipts/PAY-2026-27-000002').expect(200);
    expect(v.body).toMatchObject({ kind: 'voucher', postedBy: { fullName: cashier.fullName }, countersignedBy: { fullName: expect.stringContaining('BRANCH_MANAGER') } });

    await t.db.insert(transactions).values({ txnNo: 'TXN-300001', businessDate: '2026-11-12', postedAt: new Date('2026-11-12T05:30:00Z'), type: 'interest', mode: 'system', amountPaise: 25_00, direction: 'in', branchId: ref.branches.HO });
    // Every register type can be filtered, including part-payments (they were refused with 400).
    for (const type of ['part_payment', 'transfer']) await get(`/transactions?type=${type}`).expect(200);
    const { body } = await get('/transactions?type=interest').expect(200);
    expect(body.items[0]).toMatchObject({ txnNo: 'TXN-300001', typeLabel: 'Interest Credit', member: null, account: null, postedBy: null, receiptNo: null });
    const csv = (await get('/transactions/export.csv?period=all').expect(200)).text.trim().split('\n');
    expect(csv).toHaveLength(10);
    expect(csv.find((l) => l.includes('TXN-200004'))).toMatch(/,Fee,101002,Sunita Devi,,cash,,100,Received,/);
    expect(csv.find((l) => l.includes('TXN-300001'))).toBe('2026-11-12,11:00 AM,TXN-300001,,Interest Credit,,,,system,,25,Received,');
  });

  it('anyone who can view deposits, withdrawals or repayments can see it; others cannot', async () => {
    const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
    await get('/transactions', await signIn(t, de.username)).expect(403);
    await get('/transactions/stats', await signIn(t, de.username)).expect(403);
    await get('/receipts/RCPT-2026-27-000003', await signIn(t, de.username)).expect(403);
    const ra = await createStaff(t.db, ref, { role: 'RECOVERY_AGENT' });
    await get('/transactions', await signIn(t, ra.username)).expect(200);
  });
});
