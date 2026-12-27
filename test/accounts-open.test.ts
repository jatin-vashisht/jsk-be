import { desc, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { accountFdTerms, accountRdTerms, accounts } from '../src/modules/accounts/accounts.schema';
import { journalLines, transactions } from '../src/modules/cash/cash.schema';
import { members } from '../src/modules/members/members.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { limitsNotEnforced } from './helpers/limits';
import { factories } from './helpers/factories';
import { createStaff, signIn } from './helpers/staff';

/** Opening deposit accounts (PRD §5.23 "Open account", gap G5) and collecting registration fees (§5.6, §6.3). */
describe('Opening accounts and collecting registration fees', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let cookie: string;
  let memberId: string;

  const open = (body: object, c = cookie) => t.request().post('/api/v1/accounts').set('Cookie', c).send(body);
  const fees = (memberNo: string, body: object, c = cookie) => t.request().post(`/api/v1/members/${memberNo}/fees`).set('Cookie', c).send(body);

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    cookie = await signIn(t, 'meena.k');
    const m = await factories(t.db, ref).member({ name: 'Ramesh Kumar Gupta' });
    memberId = m.id;
  });

  describe('savings (SB)', () => {
    it('opens with an opening deposit at the savings rate (locked), numbered after the member', async () => {
      const { body } = await open({ memberNo: '101001', product: 'SB', openingDepositPaise: 5_000_00, mode: 'cash' }).expect(201);
      expect(body.account).toMatchObject({ accountNo: 'SB-1001', product: 'SB', status: 'active', openedOn: '2026-11-12', rateBp: 400, balancePaise: 5_000_00, availablePaise: 5_000_00, member: { memberNo: '101001' } });
      expect(body.receipt).toMatchObject({ receiptNo: 'RCPT-2026-27-000001', amountPaise: 5_000_00, account: { accountNo: 'SB-1001', balanceAfterPaise: 5_000_00 } });
      const [a] = await t.db.select().from(accounts).where(eq(accounts.accountNo, 'SB-1001'));
      expect(a.schemeId).toBe(ref.depositSchemes.SAVINGS);
      // Opening without money is allowed (no receipt).
      await t.db.update(accounts).set({ status: 'closed' }).where(eq(accounts.id, a.id));
      const empty = await open({ memberNo: '101001', product: 'SB', openingDepositPaise: 0, mode: 'cash' }).expect(201);
      expect(empty.body).toMatchObject({ account: { accountNo: 'SB-1001-2', balancePaise: 0 }, receipt: null });
    });

    it('one open savings account per member; only active members', async () => {
      await open({ memberNo: '101001', product: 'SB', openingDepositPaise: 0, mode: 'cash' }).expect(201);
      const again = await open({ memberNo: '101001', product: 'SB', openingDepositPaise: 0, mode: 'cash' }).expect(409);
      expect(again.body).toMatchObject({ code: 'SB_EXISTS', message: '101001 already has a savings account (SB-1001).' });
      await t.db.update(members).set({ status: 'pending_approval' }).where(eq(members.id, memberId));
      const pending = await open({ memberNo: '101001', product: 'RD', instalmentPaise: 1_000_00, tenureMonths: 24, mode: 'cash' }).expect(409);
      expect(pending.body).toMatchObject({ code: 'MEMBER_NOT_ACTIVE', message: 'Accounts can be opened only for active members.' });
      await open({ memberNo: '109999', product: 'SB', openingDepositPaise: 0, mode: 'cash' }).expect(404);
    });
  });

  describe('recurring deposit (RD)', () => {
    it('opens with the first instalment paid; terms, instalment day and maturity are stored', async () => {
      const { body } = await open({ memberNo: '101001', product: 'RD', instalmentPaise: 1_500_00, tenureMonths: 36, mode: 'upi', reference: 'UPI-778899' }).expect(201);
      expect(body.account).toMatchObject({ accountNo: 'RD-1001-01', rateBp: 650, balancePaise: 1_500_00, rd: { instalmentPaise: 1_500_00, tenureMonths: 36, instalmentDay: 12, maturityDate: '2029-11-12', paidInstalments: 1 } });
      const second = await open({ memberNo: '101001', product: 'RD', instalmentPaise: 1_000_00, tenureMonths: 12, mode: 'cash' }).expect(201);
      expect(second.body.account.accountNo).toBe('RD-1001-02');
      const [terms] = await t.db.select().from(accountRdTerms);
      expect(terms).toMatchObject({ instalmentPaise: 1_500_00, tenureMonths: 36 });
    });

    it('an instalment taken from the member’s savings', async () => {
      await open({ memberNo: '101001', product: 'SB', openingDepositPaise: 10_000_00, mode: 'cash' }).expect(201);
      const { body } = await open({ memberNo: '101001', product: 'RD', instalmentPaise: 2_000_00, tenureMonths: 24, mode: 'transfer', sourceAccountNo: 'SB-1001' }).expect(201);
      expect(body.receipt.sourceAccount).toEqual({ accountNo: 'SB-1001', balanceAfterPaise: 8_000_00 });
    });

    it('on the 31st the instalment day is the 28th (every month has one)', async () => {
      t.clock.set('2026-12-31T11:00:00+05:30');
      cookie = await signIn(t, 'meena.k');
      const { body } = await open({ memberNo: '101001', product: 'RD', instalmentPaise: 1_000_00, tenureMonths: 12, mode: 'cash' }).expect(201);
      expect(body.account.rd).toMatchObject({ instalmentDay: 28, maturityDate: '2027-12-31' });
    });
  });

  describe('fixed deposit (FD)', () => {
    it('opens with the principal, the FD rate, maturity and instruction', async () => {
      const { body } = await open({ memberNo: '101001', product: 'FD', principalPaise: 1_00_000_00, termMonths: 24, maturityInstruction: 'renew', mode: 'cheque', reference: '004512' }).expect(201);
      expect(body.account).toMatchObject({ accountNo: 'FD-1001-01', rateBp: 750, balancePaise: 1_00_000_00, fd: { principalPaise: 1_00_000_00, termMonths: 24, maturityDate: '2028-11-12', maturityInstruction: 'renew' } });
      const [terms] = await t.db.select().from(accountFdTerms);
      expect(terms.maturityInstruction).toBe('renew');
      const lines = await t.db.select().from(journalLines);
      expect(lines.map((l) => l.glCode).sort()).toEqual(['BANK', 'FD']);
    });
  });

  it('checks the amounts and terms (screen messages)', async () => {
    const r = await open({ memberNo: '101001', product: 'RD', instalmentPaise: 50_00, tenureMonths: 6, mode: 'cash' }).expect(400);
    expect(r.body.fieldErrors).toEqual({ instalmentPaise: 'At least ₹100', tenureMonths: 'Between 12 and 60 months' });
    const f = await open({ memberNo: '101001', product: 'FD', principalPaise: 500_00, termMonths: 48, maturityInstruction: 'spend', mode: 'cash' }).expect(400);
    expect(f.body.fieldErrors).toEqual({ principalPaise: 'At least ₹1,000', termMonths: 'Between 12 and 36 months', maturityInstruction: 'Pick what happens at maturity' });
    const s = await open({ memberNo: '101001', product: 'SB', openingDepositPaise: 100_50, mode: 'upi' }).expect(400);
    expect(s.body.fieldErrors).toEqual({ openingDepositPaise: 'Whole rupees only', reference: 'Enter the UPI / bank reference' });
    const p = await open({ memberNo: '101001', product: 'SHARE', mode: 'cash' }).expect(400);
    expect(Object.keys(p.body.fieldErrors)).toEqual(['product']);
  });

  it('RD and FD need their amount and term; a cheque needs its number', async () => {
    const rd = await open({ memberNo: '101001', product: 'RD', mode: 'cash' }).expect(400);
    expect(rd.body.fieldErrors).toEqual({ instalmentPaise: 'Enter the instalment', tenureMonths: 'Between 12 and 60 months' });
    const fd = await open({ memberNo: '101001', product: 'FD', mode: 'cheque' }).expect(400);
    expect(fd.body.fieldErrors).toEqual({ principalPaise: 'Enter the amount', termMonths: 'Between 12 and 36 months' });
    const chq = await open({ memberNo: '101001', product: 'FD', principalPaise: 10_000_00, termMonths: 12, mode: 'cheque' }).expect(400);
    expect(chq.body.fieldErrors).toEqual({ reference: 'Enter the cheque number' });
    // A savings account can open with no opening deposit field at all.
    const sb = await open({ memberNo: '101001', product: 'SB', mode: 'cash' }).expect(201);
    expect(sb.body.receipt).toBeNull();
  });

  it('money from another member’s savings is refused; account details and 404', async () => {
    const other = await factories(t.db, ref).member({ name: 'Other', no: '101002' });
    await factories(t.db, ref).account(other.id, { product: 'SB', balance: 50_000, no: 'SB-1002' });
    const r = await open({ memberNo: '101001', product: 'FD', principalPaise: 10_000_00, termMonths: 12, mode: 'transfer', sourceAccountNo: 'SB-1002' }).expect(400);
    expect(r.body.fieldErrors).toEqual({ sourceAccountNo: "Pick one of this member's own savings accounts" });
    await open({ memberNo: '101001', product: 'SB', openingDepositPaise: 1_000_00, mode: 'cash' }).expect(201);
    const d = await t.request().get('/api/v1/accounts/sb-1001').set('Cookie', cookie).expect(200);
    expect(d.body).toMatchObject({ accountNo: 'SB-1001', productName: 'Savings', balancePaise: 1_000_00, rd: null, fd: null, branch: { name: 'Head Office, Badli' } });
    await t.request().get('/api/v1/accounts/SB-9999').set('Cookie', cookie).expect(404);
  });

  it('needs deposits.create (and cash.post for cash)', async () => {
    await t.request().post('/api/v1/accounts').send({}).expect(401);
    const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
    await open({ memberNo: '101001', product: 'SB', openingDepositPaise: 0, mode: 'cash' }, await signIn(t, de.username)).expect(403);
  });

  describe('registration fees', () => {
    it('one receipt from the amounts typed at registration: fee, monthly deposit into savings, first compulsory deposit, passbook', async () => {
      await t.db
        .update(members)
        .set({ status: 'pending_approval', kycStatus: 'pending', registrationFeePaise: 100_00, monthlyDepositPaise: 1_000_00, firstCompulsoryDepositPaise: 500_00, passbookFeePaise: 50_00 })
        .where(eq(members.id, memberId));
      const { body } = await fees('101001', { mode: 'cash' }).expect(201);
      expect(body).toMatchObject({
        receiptNo: 'RCPT-2026-27-000001',
        totalPaise: 1_650_00,
        lines: [
          { code: 'registration_fee', label: 'Registration fee', amountPaise: 100_00 },
          { code: 'monthly_deposit', label: 'Monthly deposit', amountPaise: 1_000_00 },
          { code: 'first_cd', label: 'First compulsory deposit', amountPaise: 500_00 },
          { code: 'passbook', label: 'Passbook & ID card', amountPaise: 50_00 },
        ],
        accounts: ['CD-1001', 'SB-1001'],
        mode: 'cash',
      });
      const txns = await t.db.select().from(transactions).orderBy(transactions.txnNo);
      expect(txns.map((x) => [x.type, x.amountPaise, x.receiptNo])).toEqual([
        ['fee', 100_00, 'RCPT-2026-27-000001'],
        ['deposit', 1_000_00, 'RCPT-2026-27-000001'],
        ['deposit', 500_00, 'RCPT-2026-27-000001'],
        ['fee', 50_00, 'RCPT-2026-27-000001'],
      ]);
      const accts = await t.db.select().from(accounts).where(eq(accounts.memberId, memberId)).orderBy(accounts.accountNo);
      expect(accts.map((a) => [a.accountNo, a.product, a.balancePaise, a.rateBp])).toEqual([
        ['CD-1001', 'CD', 500_00, 500],
        ['SB-1001', 'SB', 1_000_00, 400],
      ]);
      const profile = await t.request().get('/api/v1/members/101001').set('Cookie', cookie).expect(200);
      expect(profile.body).toMatchObject({ feesReceiptNo: 'RCPT-2026-27-000001', summary: { depositsPaise: 1_500_00 } });
      const next = await t.request().post('/api/v1/transactions').set('Cookie', cookie).send({ kind: 'deposit', accountNo: 'CD-1001', amountPaise: 100_00, mode: 'cash' }).expect(201);
      expect(next.body.receiptNo).toBe('RCPT-2026-27-000002');
    });

    it('a member registered before fees were typed: the old receipt without shares (registration fee, first CD, passbook)', async () => {
      const { body } = await fees('101001', { mode: 'cash' }).expect(201);
      expect(body).toMatchObject({ totalPaise: 550_00, accounts: ['CD-1001'] });
      expect(body.lines.map((l: { code: string; amountPaise: number }) => [l.code, l.amountPaise])).toEqual([
        ['registration_fee', 0],
        ['monthly_deposit', 0],
        ['first_cd', 500_00],
        ['passbook', 50_00],
      ]);
    });

    it('two people collecting at the same moment: only one receipt', async () => {
      const [a, b] = await Promise.all([fees('101001', { mode: 'cash' }), fees('101001', { mode: 'cash' })]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      expect(await t.db.select().from(transactions)).toHaveLength(2); // first CD and passbook (₹0 lines post nothing)
    });

    it('only once; never for a closed membership; UPI needs a reference', async () => {
      await fees('101001', { mode: 'upi', reference: 'UPI-55443' }).expect(201);
      const twice = await fees('101001', { mode: 'cash' }).expect(409);
      expect(twice.body).toMatchObject({ code: 'FEES_ALREADY_COLLECTED', message: 'Registration fees were already collected (receipt RCPT-2026-27-000001).' });
      const m2 = await factories(t.db, ref).member({ name: 'Gone', no: '101002', status: 'rejected' });
      const closed = await fees(m2.memberNo, { mode: 'cash' }).expect(409);
      expect(closed.body.code).toBe('MEMBER_CLOSED');
      const noRef = await fees('101001', { mode: 'upi' }).expect(400);
      expect(noRef.body.fieldErrors).toEqual({ reference: 'Enter the UPI / bank reference' });
    });

    it('needs members.create (and cash.post for cash)', async () => {
      const ra = await createStaff(t.db, ref, { role: 'RECOVERY_AGENT' });
      await fees('101001', { mode: 'cash' }, await signIn(t, ra.username)).expect(403);
      const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
      const deCookie = await signIn(t, de.username);
      const cash = await fees('101001', { mode: 'cash' }, deCookie).expect(403);
      expect(cash.body.message).toBe("You can't take or pay out cash.");
      await fees('101001', { mode: 'upi', reference: 'UPI-12345' }, deCookie).expect(201);
    });

    it('the ledger: fee income and the compulsory deposit, all against cash', async () => {
      await fees('101001', { mode: 'cash' }).expect(201);
      const lines = await t.db.select().from(journalLines);
      const by = (gl: string, side: 'debitPaise' | 'creditPaise') => lines.filter((l) => l.glCode === gl).reduce((s, l) => s + l[side], 0);
      expect(by('CASH', 'debitPaise')).toBe(550_00);
      expect(by('FEE_INCOME', 'creditPaise')).toBe(50_00);
      expect(by('SHARE', 'creditPaise')).toBe(0);
      expect(by('CD', 'creditPaise')).toBe(500_00);
      const [last] = await t.db.select().from(transactions).orderBy(desc(transactions.txnNo)).limit(1);
      expect(last.txnNo).toBe('TXN-200002');
    });
  });
});
