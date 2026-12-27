import { and, eq } from 'drizzle-orm';
import { accounts } from '../src/modules/accounts/accounts.schema';
import { auditLog } from '../src/modules/audit/audit.schema';
import { journalEntries, journalLines, transactions } from '../src/modules/cash/cash.schema';
import { members } from '../src/modules/members/members.schema';
import { createTestApp, type TestApp } from './helpers/app';
import type { ReferenceIds } from '../src/db/seed/reference';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { createStaff, signIn } from './helpers/staff';

const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');

/**
 * Deactivating a member (PRD §6.3, DEC-24): checks, the final settlement with closing interest, the payout (bank
 * transfer, or cash up to the s.269T cap), every account closed and the membership closed, approved by the super
 * admin with a code. The test clock is 12 Nov 2026.
 */
describe('Member deactivation with final settlement', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: string;
  let entry: string;
  let f: ReturnType<typeof factories>;

  const as = (cookie: string) => ({
    get: (p: string) => t.request().get(`/api/v1${p}`).set('Cookie', cookie),
    post: (p: string, body?: object) => t.request().post(`/api/v1${p}`).set('Cookie', cookie).send(body ?? {}),
  });
  const upload = async (cookie: string, owner: string) =>
    (await t.request().post('/api/v1/files').set('Cookie', cookie).field('purpose', 'member_closure_request').field('owner', owner).attach('file', PDF, 'closure.pdf').expect(201)).body.id as string;

  /** A member with ₹20,000 savings at 4% and ₹5,000 compulsory deposit at 5%, both opened on 1 Apr 2026. */
  async function saver(no: string, savings = 20_000, cd = 5_000) {
    const m = await f.member({ name: `Saver ${no}`, no });
    const sb = await f.account(m.id, { product: 'SB', balance: savings, no: `SB-${no.slice(2)}` });
    const c = await f.account(m.id, { product: 'CD', balance: cd, no: `CD-${no.slice(2)}` });
    await t.db.update(accounts).set({ rateBp: 400, openedOn: '2026-04-01' }).where(eq(accounts.id, sb.id));
    await t.db.update(accounts).set({ rateBp: 500, openedOn: '2026-04-01' }).where(eq(accounts.id, c.id));
    return { m, sb, c };
  }
  const body = (o: Record<string, unknown>) => ({ reason: 'Moving to another city', requestedOn: '2026-11-10', notes: '', payoutMode: 'neft', reference: 'UTR4455667788', ...o });

  beforeAll(async () => {
    t = await createTestApp();
    ref = await resetDb(t.db);
    await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    await createStaff(t.db, ref, { role: 'DATA_ENTRY', username: 'pooja.r' });
    admin = await signIn(t, 'krishna.v');
    entry = await signIn(t, 'pooja.r');
    f = factories(t.db, ref);
  });
  afterAll(() => t.close());

  it('the closure quote: checks, every account with closing interest, the total and the cash cap', async () => {
    await saver('104001');
    const { body: q } = await as(admin).get('/members/104001/closure').expect(200);
    expect(q.checks.allClear).toBe(true);
    // 225 days (1 Apr → 12 Nov): ₹20,000 × 4% → ₹493.15; ₹5,000 × 5% → ₹154.11
    expect(q.lines).toEqual([
      { accountNo: 'SB-4001', product: 'SB', balancePaise: 20_000_00, interestPaise: 493_15, payoutPaise: 20_493_15 },
      { accountNo: 'CD-4001', product: 'CD', balancePaise: 5_000_00, interestPaise: 154_11, payoutPaise: 5_154_11 },
    ]);
    expect(q.totals).toEqual({ balancesPaise: 25_000_00, interestPaise: 647_26, netPaise: 25_647_26 });
    expect(q.cashCapPaise).toBe(20_000_00);
    expect(q.cashAllowed).toBe(false);
  });

  it('only the super admin can approve it', async () => {
    await as(entry).post('/approvals/challenges', { action: 'member.deactivate', recordId: '104001' }).expect(403);
  });

  it('refuses: cash over ₹20,000, a bank transfer without its reference, no closure request, a changed amount', async () => {
    const file = await upload(admin, '104001');
    const c = (await as(admin).post('/approvals/challenges', { action: 'member.deactivate', recordId: '104001' }).expect(201)).body;
    expect(c.amountPaise).toBe(25_647_26);
    const cash = await as(admin).post('/members/104001/deactivate', body({ payoutMode: 'cash', reference: '', closureRequestFileId: file, challengeId: c.challengeId, otp: '123456' })).expect(400);
    expect(cash.body.fieldErrors.payoutMode).toMatch(/bank transfer/);
    const noRef = await as(admin).post('/members/104001/deactivate', body({ reference: '', closureRequestFileId: file, challengeId: c.challengeId, otp: '123456' })).expect(400);
    expect(noRef.body.fieldErrors.reference).toBeDefined();
    const noFile = await as(admin).post('/members/104001/deactivate', body({ closureRequestFileId: undefined, challengeId: c.challengeId, otp: '123456' })).expect(400);
    expect(noFile.body.fieldErrors.closureRequestFileId).toBeDefined();
    // A deposit after the code was sent changes the amount: the code no longer matches.
    await t.db.update(accounts).set({ balancePaise: 21_000_00 }).where(eq(accounts.accountNo, 'SB-4001'));
    const changed = await as(admin).post('/members/104001/deactivate', body({ closureRequestFileId: file, challengeId: c.challengeId, otp: '123456' }));
    expect(changed.status).toBeGreaterThanOrEqual(400);
    await t.db.update(accounts).set({ balancePaise: 20_000_00 }).where(eq(accounts.accountNo, 'SB-4001'));
  });

  it('bank transfer: interest credited, every account paid out on one voucher and closed, the membership closed', async () => {
    const file = await upload(admin, '104001');
    const c = (await as(admin).post('/approvals/challenges', { action: 'member.deactivate', recordId: '104001' }).expect(201)).body;
    const { body: r } = await as(admin).post('/members/104001/deactivate', body({ closureRequestFileId: file, challengeId: c.challengeId, otp: '123456' })).expect(200);
    expect(r).toMatchObject({ memberNo: '104001', status: 'deactivated', deactivatedOn: '2026-11-12', totals: { netPaise: 25_647_26 }, payoutMode: 'neft' });
    expect(r.receiptNo).toMatch(/^PAY-/);

    const [m] = await t.db.select().from(members).where(eq(members.memberNo, '104001'));
    expect(m).toMatchObject({ status: 'deactivated', deactivatedOn: '2026-11-12', deactivationReason: 'Moving to another city', closurePayoutMode: 'neft', closureReference: 'UTR4455667788' });
    const accts = await t.db.select().from(accounts).where(eq(accounts.memberId, m.id));
    expect(accts.map((a) => [a.accountNo, a.status, a.balancePaise, a.closedOn])).toEqual(
      expect.arrayContaining([
        ['SB-4001', 'closed', 0, '2026-11-12'],
        ['CD-4001', 'closed', 0, '2026-11-12'],
      ]),
    );
    const txns = await t.db.select().from(transactions).where(eq(transactions.memberId, m.id));
    expect(txns.filter((x) => x.type === 'interest').map((x) => [x.amountPaise, x.receiptNo])).toEqual(expect.arrayContaining([[493_15, null], [154_11, null]]));
    const payouts = txns.filter((x) => x.type === 'closure_payout');
    expect(payouts.map((x) => x.amountPaise).sort()).toEqual([20_493_15, 5_154_11].sort());
    expect(new Set(payouts.map((x) => x.receiptNo))).toEqual(new Set([r.receiptNo]));
    expect(payouts.every((x) => x.mode === 'neft' && x.reference === 'UTR4455667788')).toBe(true);

    // Every journal entry balances.
    for (const x of txns) {
      const lines = await t.db.select({ d: journalLines.debitPaise, c: journalLines.creditPaise }).from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).where(eq(journalEntries.txnId, x.id));
      expect(lines.length).toBeGreaterThan(1);
      expect(lines.reduce((sum, l) => sum + l.d, 0)).toBe(lines.reduce((sum, l) => sum + l.c, 0));
    }
    const audit = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'member.deactivated'), eq(auditLog.recordId, '104001')));
    expect(audit).toHaveLength(1);
    expect(audit[0].otpVerified).toBe(true);

    // Closed: no new entries, no second deactivation, the profile says so.
    const again = await as(admin).post('/approvals/challenges', { action: 'member.deactivate', recordId: '104001' });
    expect(again.status).toBe(409);
    const profile = (await as(admin).get('/members/104001').expect(200)).body;
    expect(profile.status).toBe('deactivated');
  });

  it('cash payout within the cap', async () => {
    await saver('104002', 4_000, 1_000);
    const q = (await as(admin).get('/members/104002/closure').expect(200)).body;
    expect(q.cashAllowed).toBe(true);
    const file = await upload(admin, '104002');
    const c = (await as(admin).post('/approvals/challenges', { action: 'member.deactivate', recordId: '104002' }).expect(201)).body;
    const { body: r } = await as(admin).post('/members/104002/deactivate', body({ payoutMode: 'cash', reference: '', closureRequestFileId: file, challengeId: c.challengeId, otp: '123456' })).expect(200);
    expect(r).toMatchObject({ status: 'deactivated', payoutMode: 'cash' });
  });

  it('blocked while a check fails (running loan): 409 with the checks', async () => {
    const { m } = await saver('104003');
    await f.loan(m.id, { principal: 50_000 });
    const q = (await as(admin).get('/members/104003/closure').expect(200)).body;
    expect(q.checks.allClear).toBe(false);
    const c = await as(admin).post('/approvals/challenges', { action: 'member.deactivate', recordId: '104003' });
    expect(c.status).toBe(409);
    expect(c.body.code).toBe('DEACTIVATION_BLOCKED');
  });
});
