import { desc, eq, sql } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { accounts } from '../src/modules/accounts/accounts.schema';
import { auditLog } from '../src/modules/audit/audit.schema';
import { journalEntries, journalLines, transactions } from '../src/modules/cash/cash.schema';
import { PostingService } from '../src/modules/cash/posting.service';
import { members } from '../src/modules/members/members.schema';
import { limitRules } from '../src/modules/settings/settings.schema';
import { staffPermissionOverrides } from '../src/modules/staff/staff.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { limitsNotEnforced } from './helpers/limits';
import { factories } from './helpers/factories';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Counter deposits and withdrawals through the PostingService (PRD §5.25, backend plan §6.1). */
const URL = '/api/v1/transactions';

describe('Posting money (deposits and withdrawals)', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let cashier: TestStaff;
  let cookie: string;
  let memberId: string;

  const post = (body: object, c = cookie) => t.request().post(URL).set('Cookie', c).send(body);
  const balance = async (accountNo: string) => (await t.db.select().from(accounts).where(eq(accounts.accountNo, accountNo)))[0].balancePaise;
  const linesFor = async (txnNo: string) => {
    const [txn] = await t.db.select().from(transactions).where(eq(transactions.txnNo, txnNo));
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.txnId, txn.id));
    return t.db.select({ gl: journalLines.glCode, accountId: journalLines.accountId, debit: journalLines.debitPaise, credit: journalLines.creditPaise }).from(journalLines).where(eq(journalLines.entryId, entry.id));
  };

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k', branch: 'BADLI' });
    cookie = await signIn(t, 'meena.k');
    const f = factories(t.db, ref);
    const m = await f.member({ name: 'Ramesh Kumar Gupta' });
    memberId = m.id;
    await f.account(m.id, { product: 'SB', balance: 10_000, no: 'SB-1001' });
    await f.account(m.id, { product: 'CD', balance: 6_000, no: 'CD-1001' });
    await f.account(m.id, { product: 'RD', balance: 3_000, no: 'RD-1001-01' });
    await f.account(m.id, { product: 'FD', balance: 50_000, no: 'FD-1001-01' });
  });

  describe('deposits', () => {
    it('a cash deposit: receipt, transaction, balanced journal (cash ↑, savings ↑), new balance, audit', async () => {
      const { body } = await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 2_500_00, mode: 'cash', remarks: 'Monthly saving' }).expect(201);
      expect(body).toMatchObject({
        txnNo: 'TXN-200001',
        receiptNo: 'RCPT-2026-27-000001',
        businessDate: '2026-11-12',
        kind: 'deposit',
        mode: 'cash',
        amountPaise: 2_500_00,
        remarks: 'Monthly saving',
        member: { memberNo: 'JSV-M-1001', fullName: 'Ramesh Kumar Gupta' },
        account: { accountNo: 'SB-1001', product: 'SB', balanceBeforePaise: 10_000_00, balanceAfterPaise: 12_500_00 },
        postedBy: { staffNo: cashier.staffNo, fullName: cashier.fullName },
        branch: { name: 'Badli Branch' },
      });
      expect(await balance('SB-1001')).toBe(12_500_00);
      const [sbAcct] = await t.db.select().from(accounts).where(eq(accounts.accountNo, 'SB-1001'));
      expect(await linesFor('TXN-200001')).toEqual(
        expect.arrayContaining([
          { gl: 'CASH', accountId: null, debit: 2_500_00, credit: 0 },
          { gl: 'SB', accountId: sbAcct.id, debit: 0, credit: 2_500_00 },
        ]),
      );
      const [txn] = await t.db.select().from(transactions).where(eq(transactions.txnNo, 'TXN-200001'));
      expect(txn).toMatchObject({ type: 'deposit', direction: 'in', status: 'completed', postedByStaffId: cashier.id, branchId: ref.branches.BADLI, memberId });
      const [a] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'txn.posted')).orderBy(desc(auditLog.at)).limit(1);
      expect(a).toMatchObject({ actorId: cashier.id, recordType: 'transaction', recordId: 'TXN-200001' });
    });

    it('numbers run on: TXN-200002, RCPT-…-000002; payouts have their own PAY series', async () => {
      await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'cash' }).expect(201);
      const second = await post({ kind: 'deposit', accountNo: 'CD-1001', amountPaise: 500_00, mode: 'cash' }).expect(201);
      expect(second.body).toMatchObject({ txnNo: 'TXN-200002', receiptNo: 'RCPT-2026-27-000002' });
      const out = await post({ kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 1_000_00, mode: 'cash' }).expect(201);
      expect(out.body).toMatchObject({ txnNo: 'TXN-200003', receiptNo: 'PAY-2026-27-000001' });
    });

    it('UPI, cheque and NEFT need a reference and go through the bank', async () => {
      const upi = await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'upi' }).expect(400);
      expect(upi.body.fieldErrors).toEqual({ reference: 'Enter the UPI / bank reference' });
      const chq = await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'cheque', reference: '12' }).expect(400);
      expect(chq.body.fieldErrors).toEqual({ reference: 'Enter the cheque number' });
      const ok = await post({ kind: 'deposit', accountNo: 'RD-1001-01', amountPaise: 1_000_00, mode: 'upi', reference: 'UPI/4521/889' }).expect(201);
      expect(ok.body.reference).toBe('UPI/4521/889');
      expect((await linesFor(ok.body.txnNo)).map((l) => l.gl).sort()).toEqual(['BANK', 'RD']);
    });

    it('deposits go only to savings, compulsory thrift or RD', async () => {
      const fd = await post({ kind: 'deposit', accountNo: 'FD-1001-01', amountPaise: 100_00, mode: 'cash' }).expect(400);
      expect(fd.body.fieldErrors).toEqual({ accountNo: 'Deposits go to a savings, compulsory thrift or recurring deposit account' });
    });
  });

  describe('withdrawals', () => {
    it('a cash withdrawal from savings: savings ↓, cash ↓', async () => {
      const { body } = await post({ kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 4_000_00, mode: 'cash' }).expect(201);
      expect(body.account).toMatchObject({ balanceBeforePaise: 10_000_00, balanceAfterPaise: 6_000_00 });
      expect((await linesFor(body.txnNo)).map((l) => [l.gl, l.debit, l.credit]).sort()).toEqual([
        ['CASH', 0, 4_000_00],
        ['SB', 4_000_00, 0],
      ]);
    });

    it('only from savings, only what is not blocked, cash up to ₹20,000, above ₹50,000 waits for a countersign', async () => {
      const cd = await post({ kind: 'withdrawal', accountNo: 'CD-1001', amountPaise: 100_00, mode: 'cash' }).expect(400);
      expect(cd.body.fieldErrors).toEqual({ accountNo: 'Withdrawals are only from savings accounts' });

      await t.db.update(accounts).set({ blockedPaise: 6_000_00 }).where(eq(accounts.accountNo, 'SB-1001'));
      const short = await post({ kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 5_000_00, mode: 'cash' }).expect(409);
      expect(short.body).toMatchObject({ code: 'INSUFFICIENT_FUNDS', message: 'Only ₹4,000 is available in SB-1001 (₹6,000 is blocked as security).', details: { availablePaise: 4_000_00 } });

      await t.db.update(accounts).set({ blockedPaise: 0, balancePaise: 100_000_00 }).where(eq(accounts.accountNo, 'SB-1001'));
      const cash = await post({ kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 25_000_00, mode: 'cash' }).expect(400);
      expect(cash.body.fieldErrors).toEqual({ amountPaise: 'Cash withdrawals above ₹20,000 must be paid by transfer or cheque' });
      await post({ kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 25_000_00, mode: 'cheque', reference: '000123' }).expect(201);
      const big = await post({ kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 60_000_00, mode: 'neft', reference: 'NEFT-99' }).expect(202);
      expect(big.body).toMatchObject({ status: 'pending_countersign', receiptNo: null }); // countersign.test.ts covers the rest
    });

    it('two withdrawals at the same moment cannot overdraw the account', async () => {
      const [a, b] = await Promise.all([
        post({ kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 6_000_00, mode: 'cash' }),
        post({ kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 6_000_00, mode: 'cash' }),
      ]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      expect(await balance('SB-1001')).toBe(4_000_00);
    });
  });

  describe('transfers from the member’s own savings', () => {
    it('moves money from savings into the RD (one entry, both accounts)', async () => {
      const { body } = await post({ kind: 'deposit', accountNo: 'RD-1001-01', amountPaise: 1_500_00, mode: 'transfer', sourceAccountNo: 'SB-1001' }).expect(201);
      expect(await balance('RD-1001-01')).toBe(4_500_00);
      expect(await balance('SB-1001')).toBe(8_500_00);
      expect((await linesFor(body.txnNo)).map((l) => [l.gl, l.debit, l.credit]).sort()).toEqual([
        ['RD', 0, 1_500_00],
        ['SB', 1_500_00, 0],
      ]);
      const short = await post({ kind: 'deposit', accountNo: 'RD-1001-01', amountPaise: 20_000_00, mode: 'transfer', sourceAccountNo: 'SB-1001' }).expect(409);
      expect(short.body.code).toBe('INSUFFICIENT_FUNDS');
    });

    it('the source must be the same member’s savings account', async () => {
      const f = factories(t.db, ref);
      const other = await f.member({ name: 'Someone Else', no: 'JSV-M-1002' });
      await f.account(other.id, { product: 'SB', balance: 50_000, no: 'SB-1002' });
      const r = await post({ kind: 'deposit', accountNo: 'RD-1001-01', amountPaise: 100_00, mode: 'transfer', sourceAccountNo: 'SB-1002' }).expect(400);
      expect(r.body.fieldErrors).toEqual({ sourceAccountNo: "Pick one of this member's own savings accounts" });
      const self = await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'transfer', sourceAccountNo: 'SB-1001' }).expect(400);
      expect(self.body.fieldErrors).toEqual({ sourceAccountNo: "Pick one of this member's own savings accounts" });
    });
  });

  describe('checks', () => {
    it('amount, account and remarks', async () => {
      const r = await post({ kind: 'deposit', accountNo: '', amountPaise: 0, mode: 'cash', remarks: 'x'.repeat(121) }).expect(400);
      expect(r.body.fieldErrors).toEqual({ accountNo: 'Select the account or loan', amountPaise: 'Enter the amount', remarks: 'Keep remarks under 120 characters' });
      const paise = await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 1_050, mode: 'cash' }).expect(400);
      expect(paise.body.fieldErrors).toEqual({ amountPaise: 'Whole rupees only' });
      const huge = await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 10_00_001_00, mode: 'cash' }).expect(400);
      expect(huge.body.fieldErrors).toEqual({ amountPaise: 'Amounts over ₹10,00,000 need the branch manager' });
      const unknown = await post({ kind: 'deposit', accountNo: 'SB-9999', amountPaise: 100_00, mode: 'cash' }).expect(400);
      expect(unknown.body.fieldErrors).toEqual({ accountNo: 'Unknown account' });
    });

    it('closed accounts and closed memberships take no entries', async () => {
      await t.db.update(accounts).set({ status: 'closed' }).where(eq(accounts.accountNo, 'CD-1001'));
      const closed = await post({ kind: 'deposit', accountNo: 'CD-1001', amountPaise: 100_00, mode: 'cash' }).expect(409);
      expect(closed.body).toMatchObject({ code: 'ACCOUNT_CLOSED', message: 'CD-1001 is closed.' });
      await t.db.update(members).set({ status: 'deactivated' }).where(eq(members.id, memberId));
      const gone = await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'cash' }).expect(409);
      expect(gone.body.code).toBe('MEMBER_CLOSED');
    });

    it('permissions: deposits.create / withdrawals.create, and cash.post for cash', async () => {
      await t.request().post(URL).send({}).expect(401);
      const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
      await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'upi', reference: 'UPI-1234' }, await signIn(t, de.username)).expect(403);
      const ra = await createStaff(t.db, ref, { role: 'RECOVERY_AGENT' });
      await post({ kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'cash' }, await signIn(t, ra.username)).expect(403);
      // A cashier without cash.post can still take UPI.
      await t.db.insert(staffPermissionOverrides).values({ staffId: cashier.id, permissionKey: 'cash.post', effect: 'revoke' });
      const noCash = await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'cash' }).expect(403);
      expect(noCash.body.message).toBe("You can't take or pay out cash.");
      await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'upi', reference: 'UPI-1234' }).expect(201);
    });

    it('the same idempotency key posts once and returns the same receipt', async () => {
      const body = { kind: 'deposit', accountNo: 'SB-1001', amountPaise: 700_00, mode: 'cash', idempotencyKey: 'counter-1-abc' };
      const a = await post(body).expect(201);
      const b = await post(body).expect(201);
      expect(b.body.txnNo).toBe(a.body.txnNo);
      expect(await balance('SB-1001')).toBe(10_700_00);
      expect(await t.db.select().from(transactions)).toHaveLength(1);
    });
  });

  describe('PostingService guards (not reachable through the API)', () => {
    const actor = () => ({ staffId: cashier.id, branchId: ref.branches.BADLI, name: cashier.fullName, role: 'CASHIER' });
    it('unknown account or member, and an account of another member', async () => {
      const svc = t.app.get(PostingService);
      const [sb] = await t.db.select().from(accounts).where(eq(accounts.accountNo, 'SB-1001'));
      await expect(svc.post({ type: 'deposit', mode: 'cash', amountPaise: 100, memberId, accountId: '00000000-0000-7000-8000-000000000001', narration: 'x' }, actor(), {})).rejects.toMatchObject({ status: 404 });
      await expect(svc.post({ type: 'fee', mode: 'cash', amountPaise: 100, memberId: '00000000-0000-7000-8000-000000000002', narration: 'x' }, actor(), {})).rejects.toMatchObject({ status: 404 });
      const other = await factories(t.db, ref).member({ name: 'Other', no: 'JSV-M-1002' });
      await expect(svc.post({ type: 'deposit', mode: 'cash', amountPaise: 100, memberId: other.id, accountId: sb.id, narration: 'x' }, actor(), {})).rejects.toMatchObject({ response: { code: 'WRONG_MEMBER' } });
    });

    it('replays: a fee (no account) and a withdrawal return the first result', async () => {
      const svc = t.app.get(PostingService);
      const fee = { type: 'fee' as const, mode: 'cash' as const, amountPaise: 50_00, memberId, narration: 'Passbook', idempotencyKey: 'fee-key-0001' };
      const a = await svc.post(fee, actor(), {});
      const b = await svc.post(fee, actor(), {});
      expect(b).toMatchObject({ txnNo: a.txnNo, replayed: true });
      const w = { kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 1_000_00, mode: 'cash', idempotencyKey: 'withdraw-key-01' };
      await post(w).expect(201);
      const again = await post(w).expect(201);
      expect(again.body.account).toMatchObject({ balanceBeforePaise: 10_000_00, balanceAfterPaise: 9_000_00 });
    });

    it('without a limit-rules row the cash payout cap is ₹20,000', async () => {
      await t.db.delete(limitRules);
      await t.db.update(accounts).set({ balancePaise: 50_000_00 }).where(eq(accounts.accountNo, 'SB-1001'));
      const r = await post({ kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 20_001_00, mode: 'cash' }).expect(400);
      expect(r.body.fieldErrors).toEqual({ amountPaise: 'Cash withdrawals above ₹20,000 must be paid by transfer or cheque' });
    });
  });

  describe('business date and receipt year', () => {
    it('late evening in India is still today; just after midnight is tomorrow', async () => {
      t.clock.set('2026-11-12T23:30:00+05:30');
      cookie = await signIn(t, 'meena.k');
      expect((await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'cash' }).expect(201)).body.businessDate).toBe('2026-11-12');
      t.clock.set('2026-11-13T00:30:00+05:30');
      cookie = await signIn(t, 'meena.k');
      expect((await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'cash' }).expect(201)).body.businessDate).toBe('2026-11-13');
    });

    it('receipt numbers start again each financial year (1 April)', async () => {
      t.clock.set('2027-03-31T15:00:00+05:30');
      cookie = await signIn(t, 'meena.k');
      expect((await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'cash' }).expect(201)).body.receiptNo).toBe('RCPT-2026-27-000001');
      t.clock.set('2027-04-01T10:00:00+05:30');
      cookie = await signIn(t, 'meena.k');
      expect((await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'cash' }).expect(201)).body.receiptNo).toBe('RCPT-2027-28-000001');
    });
  });

  describe('the ledger protects itself', () => {
    it('an unbalanced entry cannot be committed, and posted lines cannot be changed', async () => {
      const { body } = await post({ kind: 'deposit', accountNo: 'SB-1001', amountPaise: 100_00, mode: 'cash' }).expect(201);
      const [txn] = await t.db.select().from(transactions).where(eq(transactions.txnNo, body.txnNo));
      const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.txnId, txn.id));
      await expect(t.db.update(journalLines).set({ debitPaise: 1 }).where(eq(journalLines.entryId, entry.id))).rejects.toThrow();
      await expect(t.db.execute(sql`delete from journal_entries where id = ${entry.id}`)).rejects.toThrow();
      await expect(
        t.db.transaction(async (tx) => {
          const [e] = await tx.insert(journalEntries).values({ txnId: txn.id, businessDate: '2026-11-12', narration: 'bad' }).returning().catch(async () => {
            // txn already has an entry; make a fresh transaction row for the bad entry
            const [t2] = await tx.insert(transactions).values({ txnNo: 'TXN-BAD', businessDate: '2026-11-12', type: 'fee', mode: 'cash', amountPaise: 100, direction: 'in', branchId: ref.branches.HO }).returning();
            return tx.insert(journalEntries).values({ txnId: t2.id, businessDate: '2026-11-12', narration: 'bad' }).returning();
          });
          await tx.insert(journalLines).values({ entryId: e.id, glCode: 'CASH', debitPaise: 100, creditPaise: 0 });
        }),
      ).rejects.toThrow();
    });
  });
});
