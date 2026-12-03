import { and, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { accounts } from '../src/modules/accounts/accounts.schema';
import { auditLog } from '../src/modules/audit/audit.schema';
import { journalEntries, journalLines, transactions } from '../src/modules/cash/cash.schema';
import { ApprovalsService } from '../src/modules/approvals/approvals.service';
import { members } from '../src/modules/members/members.schema';
import { societySettings } from '../src/modules/settings/settings.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { createStaff, signIn, TEST_PASSWORD, type TestStaff } from './helpers/staff';

/**
 * Countersign of large withdrawals (PRD §5.24, §6.5 step 4) with a step-up approval code that is
 * bound to the action, the entry and the amount (backend plan §4.3) and sent to the approver.
 */
describe('Countersign of large withdrawals', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let cashier: TestStaff;
  let manager: TestStaff;
  let cashierCookie: string;
  let managerCookie: string;

  const as = (cookie: string) => ({
    post: (path: string, body?: object) => t.request().post(`/api/v1${path}`).set('Cookie', cookie).send(body ?? {}),
  });
  const withdraw = (amountPaise: number, extra: object = {}, cookie = cashierCookie) =>
    as(cookie).post('/transactions', { kind: 'withdrawal', accountNo: 'SB-1001', amountPaise, mode: 'neft', reference: 'NEFT-778899', ...extra });
  const challenge = (recordId: string, cookie = managerCookie, action = 'txn.countersign') => as(cookie).post('/approvals/challenges', { action, recordId });
  const countersign = (txnNo: string, challengeId: string, cookie = managerCookie, otp = '123456') => as(cookie).post(`/transactions/${txnNo}/countersign`, { challengeId, otp });
  const balance = async () => (await t.db.select().from(accounts).where(eq(accounts.accountNo, 'SB-1001')))[0].balancePaise;
  const txn = async (txnNo: string) => (await t.db.select().from(transactions).where(eq(transactions.txnNo, txnNo)))[0];

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    manager = await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s' });
    cashierCookie = await signIn(t, 'meena.k');
    managerCookie = await signIn(t, 'priya.s');
    const m = await factories(t.db, ref).member({ name: 'Ramesh Kumar Gupta' });
    await factories(t.db, ref).account(m.id, { product: 'SB', balance: 1_00_000, no: 'SB-1001' });
  });

  it('above ₹50,000 the withdrawal waits for a countersign: no money moves, the amount is held', async () => {
    const r = await withdraw(60_000_00, { idempotencyKey: 'big-withdrawal-01' }).expect(202);
    expect(r.body).toMatchObject({
      txnNo: 'TXN-200001',
      receiptNo: null,
      status: 'pending_countersign',
      amountPaise: 60_000_00,
      account: { accountNo: 'SB-1001', balanceBeforePaise: 1_00_000_00, balanceAfterPaise: 1_00_000_00 },
    });
    expect(await balance()).toBe(1_00_000_00);
    const pending = await txn('TXN-200001');
    expect(pending).toMatchObject({ status: 'pending_countersign', receiptNo: null, postedByStaffId: cashier.id });
    expect(await t.db.select().from(journalEntries).where(eq(journalEntries.txnId, pending.id))).toHaveLength(0);
    const [audit] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'txn.countersign_requested'));
    expect(audit).toMatchObject({ actorId: cashier.id, recordId: 'TXN-200001' });

    // The same request again (a retry) is the same pending entry.
    const again = await withdraw(60_000_00, { idempotencyKey: 'big-withdrawal-01' }).expect(202);
    expect(again.body).toMatchObject({ txnNo: 'TXN-200001', status: 'pending_countersign' });

    // While it waits, that money can't be paid out again.
    const next = await withdraw(45_000_00, { mode: 'cheque', reference: '000451' }).expect(409);
    expect(next.body).toMatchObject({ code: 'INSUFFICIENT_FUNDS', message: 'Only ₹40,000 is available in SB-1001 (₹60,000 is waiting for a countersign).' });
    await t.db.update(accounts).set({ blockedPaise: 10_000_00 }).where(eq(accounts.accountNo, 'SB-1001'));
    const both = await withdraw(35_000_00, { mode: 'cheque', reference: '000452' }).expect(409);
    expect(both.body.message).toBe('Only ₹30,000 is available in SB-1001 (₹10,000 is blocked as security, ₹60,000 is waiting for a countersign).');

    // Every screen that shows "available" takes the held amount off too.
    const get = (path: string) => t.request().get(`/api/v1${path}`).set('Cookie', cashierCookie).expect(200);
    const held = { balancePaise: 1_00_000_00, blockedPaise: 10_000_00, heldPaise: 60_000_00, availablePaise: 30_000_00 };
    expect((await get('/deposits/accounts?q=SB-1001')).body.items[0]).toMatchObject(held);
    expect((await get('/accounts/SB-1001')).body).toMatchObject(held);
    expect((await get('/members/JSV-M-1001')).body.accounts[0]).toMatchObject({ accountNo: 'SB-1001', blockedPaise: 10_000_00, heldPaise: 60_000_00 });
  });

  it('a manager countersigns with a code sent to their own email: the voucher is issued and the money moves', async () => {
    await withdraw(60_000_00).expect(202);
    t.clock.set('2026-11-12T12:20:00+05:30');
    const c = await challenge('TXN-200001').expect(201);
    expect(c.body).toMatchObject({
      action: 'txn.countersign',
      recordId: 'TXN-200001',
      amountPaise: 60_000_00,
      channel: 'email',
      destinationMasked: 'p•••@jsk.test',
      actionText: 'Countersign withdrawal TXN-200001 of ₹60,000 from SB-1001 (Ramesh Kumar Gupta)',
    });
    expect(c.body.challengeId).toEqual(expect.any(String));

    const done = await countersign('TXN-200001', c.body.challengeId).expect(200);
    expect(done.body).toMatchObject({
      txnNo: 'TXN-200001',
      receiptNo: 'PAY-2026-27-000001',
      status: 'completed',
      kind: 'withdrawal',
      account: { accountNo: 'SB-1001', balanceBeforePaise: 1_00_000_00, balanceAfterPaise: 40_000_00 },
      postedBy: { staffNo: cashier.staffNo, fullName: cashier.fullName },
      countersignedBy: { staffNo: manager.staffNo, fullName: manager.fullName },
    });
    expect(await balance()).toBe(40_000_00);
    const posted = await txn('TXN-200001');
    expect(posted).toMatchObject({ status: 'completed', receiptNo: 'PAY-2026-27-000001', countersignedByStaffId: manager.id, businessDate: '2026-11-12' });
    expect(posted.countersignedAt?.toISOString()).toBe('2026-11-12T06:50:00.000Z');
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.txnId, posted.id));
    const lines = await t.db.select({ gl: journalLines.glCode, debit: journalLines.debitPaise, credit: journalLines.creditPaise }).from(journalLines).where(eq(journalLines.entryId, entry.id));
    expect(lines).toEqual(expect.arrayContaining([{ gl: 'SB', debit: 60_000_00, credit: 0 }, { gl: 'BANK', debit: 0, credit: 60_000_00 }]));
    const [audit] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'txn.countersigned'));
    expect(audit).toMatchObject({ actorId: manager.id, recordId: 'TXN-200001', otpVerified: true });

    // The entry is no longer waiting (the code is used up as well).
    await countersign('TXN-200001', c.body.challengeId).expect(409);
    const late = await challenge('TXN-200001').expect(409);
    expect(late.body).toMatchObject({ code: 'NOT_PENDING', message: "TXN-200001 isn't waiting for a countersign." });
  });

  it('needs withdrawals.approve, someone other than the person who entered it, and a code for this entry and person', async () => {
    await withdraw(60_000_00).expect(202);
    await challenge('TXN-200001', cashierCookie).expect(403);
    await challenge('TXN-200999').expect(404);
    await challenge('TXN-200001', managerCookie, 'txn.unknown').expect(400);

    // The manager's own large withdrawal needs someone else.
    await t.db.update(accounts).set({ balancePaise: 2_00_000_00 }).where(eq(accounts.accountNo, 'SB-1001'));
    await withdraw(55_000_00, {}, managerCookie).expect(202);
    const own = await challenge('TXN-200002').expect(403);
    expect(own.body).toMatchObject({ code: 'OWN_ENTRY', message: 'Someone else must countersign your own entry.' });

    // A code issued for TXN-200001 can't countersign TXN-200002 (bound to the record)…
    const admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    const adminCookie = await signIn(t, 'krishna.v');
    const forFirst = await challenge('TXN-200001', adminCookie).expect(201);
    const wrongRecord = await countersign('TXN-200002', forFirst.body.challengeId, adminCookie).expect(403);
    expect(wrongRecord.body).toMatchObject({ code: 'APPROVAL_MISMATCH', message: 'This code was issued for a different approval. Ask for a new one.' });
    // …and a code sent to the manager can't be used by the super admin (bound to the person).
    const managers = await challenge('TXN-200001').expect(201);
    await countersign('TXN-200001', managers.body.challengeId, adminCookie).expect(403);
    // A wrong code counts an attempt.
    const fresh = await challenge('TXN-200001').expect(201);
    const wrong = await countersign('TXN-200001', fresh.body.challengeId, managerCookie, '000000').expect(401);
    expect(wrong.body).toMatchObject({ code: 'OTP_INVALID', details: { attemptsLeft: expect.any(Number) } });
    await countersign('TXN-200001', fresh.body.challengeId).expect(200);
    expect(admin.id).toBeDefined();
  });

  it('the money must still be there when it is countersigned', async () => {
    await withdraw(60_000_00).expect(202);
    await t.db.update(accounts).set({ blockedPaise: 50_000_00 }).where(eq(accounts.accountNo, 'SB-1001'));
    const c = await challenge('TXN-200001').expect(201);
    const r = await countersign('TXN-200001', c.body.challengeId).expect(409);
    expect(r.body).toMatchObject({ code: 'INSUFFICIENT_FUNDS', message: 'Only ₹50,000 is available in SB-1001 (₹50,000 is blocked as security).' });
    expect((await txn('TXN-200001')).status).toBe('pending_countersign');
    expect(await balance()).toBe(1_00_000_00);
  });

  it('declining (with a reason) releases the held amount; needs withdrawals.approve', async () => {
    await withdraw(60_000_00).expect(202);
    await as(cashierCookie).post('/transactions/TXN-200001/decline', { reason: 'Member asked to cancel' }).expect(403);
    const short = await as(managerCookie).post('/transactions/TXN-200001/decline', { reason: 'no' }).expect(400);
    expect(short.body.fieldErrors).toEqual({ reason: 'Give a reason (at least 5 characters) for the audit log.' });
    const r = await as(managerCookie).post('/transactions/TXN-200001/decline', { reason: 'Member asked to cancel' }).expect(200);
    expect(r.body).toMatchObject({ txnNo: 'TXN-200001', status: 'failed', statusReason: 'Declined: Member asked to cancel' });
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'txn.countersign_declined'), eq(auditLog.recordId, 'TXN-200001')));
    expect(audit).toMatchObject({ actorId: manager.id, reason: 'Member asked to cancel' });
    await withdraw(45_000_00, { mode: 'cheque', reference: '000453' }).expect(201);
    await as(managerCookie).post('/transactions/TXN-200001/decline', { reason: 'Member asked to cancel' }).expect(409);
    await as(managerCookie).post('/transactions/TXN-200999/decline', { reason: 'Member asked to cancel' }).expect(404);
  });

  it('approval codes: resend after the wait, only by the person they were sent to, at most 3 times', async () => {
    await withdraw(60_000_00).expect(202);
    const c = await challenge('TXN-200001').expect(201);
    const resend = (id: string, cookie = managerCookie) => as(cookie).post(`/approvals/challenges/${id}/resend`);
    expect((await resend(c.body.challengeId).expect(429)).body.code).toBe('OTP_RESEND_TOO_SOON');
    const admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    for (let i = 1; i <= 3; i++) {
      t.clock.set(`2026-11-12T12:0${i}:00+05:30`);
      const r = await resend(c.body.challengeId).expect(200);
      expect(r.body).toMatchObject({ challengeId: c.body.challengeId, destinationMasked: 'p•••@jsk.test' });
    }
    t.clock.set('2026-11-12T12:05:00+05:30');
    const limit = await resend(c.body.challengeId).expect(429);
    expect(limit.body).toMatchObject({ code: 'OTP_RESEND_LIMIT', message: 'Too many codes sent. Start the approval again.' });
    expect((await resend(c.body.challengeId, await signIn(t, 'krishna.v')).expect(403)).body.code).toBe('APPROVAL_MISMATCH');
    const unknown = await resend('00000000-0000-7000-8000-000000000000').expect(401);
    expect(unknown.body).toMatchObject({ code: 'OTP_CHALLENGE_INVALID', message: 'This approval code is not valid any more. Ask for a new one.' });
    await resend('not-a-uuid').expect(401);
    expect(admin.id).toBeDefined();
  });

  it('wrong codes: after 5 the code stops working; a used code and a sign-in code approve nothing', async () => {
    await withdraw(60_000_00).expect(202);
    const c = await challenge('TXN-200001').expect(201);
    for (let i = 0; i < 4; i++) await countersign('TXN-200001', c.body.challengeId, managerCookie, '000000').expect(401);
    const fifth = await countersign('TXN-200001', c.body.challengeId, managerCookie, '000000').expect(429);
    expect(fifth.body).toMatchObject({ code: 'OTP_TOO_MANY_ATTEMPTS', message: 'Too many wrong codes. Ask for a new code.' });
    expect((await countersign('TXN-200001', c.body.challengeId).expect(429)).body.code).toBe('OTP_TOO_MANY_ATTEMPTS');

    // A code from signing in is not an approval code.
    const login = await t.request().post('/api/v1/auth/staff/login').send({ login: 'priya.s', password: TEST_PASSWORD }).expect(200);
    const signInCode = await countersign('TXN-200001', login.body.challengeId).expect(401);
    expect(signInCode.body).toMatchObject({ code: 'OTP_CHALLENGE_INVALID', message: 'This approval code is not valid any more. Ask for a new one.' });

    const good = await challenge('TXN-200001').expect(201);
    await countersign('TXN-200001', good.body.challengeId).expect(200);
    t.clock.set('2026-11-12T12:01:00+05:30');
    const used = await as(managerCookie).post(`/approvals/challenges/${good.body.challengeId}/resend`).expect(401);
    expect(used.body).toMatchObject({ code: 'OTP_ALREADY_USED', message: 'This code has already been used. Ask for a new code.' });
  });

  it('a closed account or membership stops the countersign', async () => {
    await withdraw(60_000_00).expect(202);
    await t.db.update(accounts).set({ status: 'closed' }).where(eq(accounts.accountNo, 'SB-1001'));
    const c1 = await challenge('TXN-200001').expect(201);
    expect((await countersign('TXN-200001', c1.body.challengeId).expect(409)).body).toMatchObject({ code: 'ACCOUNT_CLOSED', message: 'SB-1001 is closed.' });
    await t.db.update(accounts).set({ status: 'active' }).where(eq(accounts.accountNo, 'SB-1001'));
    const [sb] = await t.db.select().from(accounts).where(eq(accounts.accountNo, 'SB-1001'));
    await t.db.update(members).set({ status: 'deactivated' }).where(eq(members.id, sb.memberId));
    const c2 = await challenge('TXN-200001').expect(201);
    expect((await countersign('TXN-200001', c2.body.challengeId).expect(409)).body.code).toBe('MEMBER_CLOSED');
  });

  it('an action nobody registered is not approvable (service guard)', async () => {
    const auth = { staff: { id: manager.id, fullName: manager.fullName, email: manager.email }, permissions: new Set(['superadmin']) } as never;
    await expect(t.app.get(ApprovalsService).challenge('member.close' as never, 'JSV-M-1001', auth)).rejects.toMatchObject({ status: 404 });
  });

  it('the threshold comes from Society settings; at or below it the withdrawal posts at once', async () => {
    await t.db.update(societySettings).set({ withdrawalApprovalAbovePaise: 1_00_000_00 });
    await withdraw(60_000_00).expect(201);
    await withdraw(40_000_00).expect(201);
    expect(await balance()).toBe(0);
  });
});

describe('Approval codes by email (OTP_PROVIDER=email)', () => {
  const MAILPIT = `http://localhost:${process.env.MAILPIT_UI_PORT ?? 8025}/api/v1`;
  let t: TestApp;
  const saved = { ...process.env };

  beforeAll(async () => {
    Object.assign(process.env, { OTP_PROVIDER: 'email', SMTP_HOST: 'localhost', SMTP_PORT: process.env.MAILPIT_SMTP_PORT ?? '1025' });
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
    process.env = saved;
  });

  async function codeFrom(address: string, subjectHas: string) {
    for (let i = 0; i < 30; i++) {
      const list = (await (await fetch(`${MAILPIT}/messages`)).json()) as { messages: { ID: string; Subject: string; To: { Address: string }[] }[] };
      const hit = list.messages.find((m) => m.To.some((x) => x.Address === address) && m.Subject.includes(subjectHas));
      if (hit) {
        const full = (await (await fetch(`${MAILPIT}/message/${hit.ID}`)).json()) as { Text: string };
        return { subject: hit.Subject, text: full.Text, code: /(\d{6})/.exec(hit.Subject)![1] };
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`no email to ${address}`);
  }

  async function signInByEmail(login: string) {
    const start = await t.request().post('/api/v1/auth/staff/login').send({ login, password: TEST_PASSWORD }).expect(200);
    const { code } = await codeFrom(`${login}@jsk.test`, 'sign-in code');
    const v = await t.request().post('/api/v1/auth/staff/otp/verify').send({ challengeId: start.body.challengeId, code }).expect(200);
    return ([] as string[]).concat(v.headers['set-cookie']).find((c) => c.startsWith('jsk_sid='))!.split(';')[0];
  }

  it('the approver gets an email naming the action and the amount; that code countersigns', async () => {
    const ref = await resetDb(t.db);
    await fetch(`${MAILPIT}/messages`, { method: 'DELETE' });
    await createStaff(t.db, ref, { role: 'CASHIER', username: 'mail.cashier' });
    await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'mail.manager' });
    const m = await factories(t.db, ref).member({ name: 'Sunita Devi' });
    await factories(t.db, ref).account(m.id, { product: 'SB', balance: 90_000, no: 'SB-1001' });
    const cashier = await signInByEmail('mail.cashier');
    await t.request().post('/api/v1/transactions').set('Cookie', cashier).send({ kind: 'withdrawal', accountNo: 'SB-1001', amountPaise: 75_000_00, mode: 'cheque', reference: '000777' }).expect(202);

    const manager = await signInByEmail('mail.manager');
    const c = await t.request().post('/api/v1/approvals/challenges').set('Cookie', manager).send({ action: 'txn.countersign', recordId: 'TXN-200001' }).expect(201);
    const mail = await codeFrom('mail.manager@jsk.test', 'Approval code');
    expect(mail.text).toContain('to approve: Countersign withdrawal TXN-200001 of ₹75,000 from SB-1001 (Sunita Devi)');
    await t.request().post('/api/v1/transactions/TXN-200001/countersign').set('Cookie', manager).send({ challengeId: c.body.challengeId, otp: mail.code }).expect(200);
  });
});
