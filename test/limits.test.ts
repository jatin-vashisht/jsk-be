import { and, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { accounts } from '../src/modules/accounts/accounts.schema';
import { auditLog } from '../src/modules/audit/audit.schema';
import { topUpBatchId } from '../src/modules/limits/limits-rules';
import { staffDailyLimits } from '../src/modules/limits/limits.schema';
import { limitRules } from '../src/modules/settings/settings.schema';
import { staff } from '../src/modules/staff/staff.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { createStaff, disableStaff, signIn, type TestStaff } from './helpers/staff';

/** Daily work limits and top-ups (PRD §5.32, §6.6; backend plan M11). */
describe('Daily work limits and top-ups', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let cashier: TestStaff;
  let cashier2: TestStaff;
  let manager: TestStaff;
  let admin: TestStaff;
  let cashierCookie: string;
  let adminCookie: string;

  const call = (method: 'get' | 'post', path: string, body?: object, cookie = cashierCookie) => {
    const r = t.request()[method](`/api/v1${path}`).set('Cookie', cookie);
    return body ? r.send(body) : r;
  };
  const post = (path: string, body: object, cookie = cashierCookie) => call('post', path, body, cookie);
  const get = (path: string, cookie = cashierCookie) => call('get', path, undefined, cookie);
  const pay = (kind: 'deposit' | 'withdrawal', amountPaise: number, mode = 'cash', cookie = cashierCookie, extra: object = {}) =>
    post('/transactions', { kind, accountNo: 'SB-1001', amountPaise, mode, reference: mode === 'cash' ? undefined : 'REF-12345', ...extra }, cookie);
  async function topUp(items: { staffNo: string; amountPaise: number }[], extra: object = {}, cookie = adminCookie) {
    const c = await post('/approvals/challenges', { action: 'limits.topup', recordId: topUpBatchId(items) }, cookie);
    if (c.status !== 201) return c;
    return post('/limits/topups', { items, reason: 'Morning top-up', challengeId: c.body.challengeId, otp: '123456', ...extra }, cookie);
  }
  const rules = (set: Partial<typeof limitRules.$inferInsert>) => t.db.update(limitRules).set(set);
  /** Awaits a request and checks its status (the top-up helper is async, so it can't chain .expect). */
  async function status(res: PromiseLike<{ status: number; body: any }>, code: number) { // eslint-disable-line @typescript-eslint/no-explicit-any
    const r = await res;
    expect(r.status, JSON.stringify(r.body)).toBe(code);
    return r;
  }

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T10:00:00+05:30');
    ref = await resetDb(t.db);
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    cashier2 = await createStaff(t.db, ref, { role: 'CASHIER', username: 'sunil.b', branch: 'BADLI' });
    manager = await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s' });
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    cashierCookie = await signIn(t, 'meena.k');
    adminCookie = await signIn(t, 'krishna.v');
    const m = await factories(t.db, ref).member({ name: 'Ramesh Kumar Gupta' });
    await factories(t.db, ref).account(m.id, { product: 'SB', balance: 2_00_000, no: 'SB-1001' });
  });

  describe('posting cash against the limit', () => {
    it("no cash before the morning top-up; UPI, cheque and NEFT don't use the limit", async () => {
      const r = await pay('deposit', 1_000_00).expect(409);
      expect(r.body).toMatchObject({ code: 'LIMIT_NOT_TOPPED_UP', message: "Your daily limit hasn't been topped up yet today. Ask the super admin for a top-up." });
      await pay('deposit', 50_000_00, 'upi').expect(201);
      await pay('withdrawal', 30_000_00, 'cheque').expect(201);
      expect((await get('/limits/me').expect(200)).body).toMatchObject({ limitPaise: 0, usedPaise: 0, status: 'not_topped_up' });
    });

    it('after a top-up: cash up to what is left, then refused with how much is left', async () => {
      const r = await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 10_000_00 }]), 201);
      expect(r.body).toEqual({
        date: '2026-11-12',
        totalPaise: 10_000_00,
        items: [{ staffNo: cashier.staffNo, fullName: cashier.fullName, addedPaise: 10_000_00, limitPaise: 10_000_00, usedPaise: 0, leftPaise: 10_000_00 }],
      });
      await pay('deposit', 6_000_00).expect(201);
      const over = await pay('deposit', 5_000_00).expect(409);
      expect(over.body).toMatchObject({
        code: 'LIMIT_EXCEEDED',
        message: 'Over your daily limit: this ₹5,000 cash entry needs more than the ₹4,000 you have left today.',
        details: { limitPaise: 10_000_00, usedPaise: 6_000_00, leftPaise: 4_000_00 },
      });
      await pay('withdrawal', 4_000_00).expect(201);
      const me = await get('/limits/me').expect(200);
      expect(me.body).toMatchObject({
        date: '2026-11-12',
        hasLimit: true,
        limitPaise: 10_000_00,
        usedPaise: 10_000_00,
        leftPaise: 0,
        status: 'exhausted',
        warn: true,
        byKind: { deposits: { paise: 6_000_00, entries: 1 }, withdrawals: { paise: 4_000_00, entries: 1 } },
        request: null,
        canRequest: true,
      });
      const [audit] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'limits.topped_up'));
      expect(audit).toMatchObject({ actorId: admin.id, recordId: cashier.staffNo, otpVerified: true, reason: 'Morning top-up' });
    });

    it('two cash entries at the same moment cannot go over the limit', async () => {
      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 10_000_00 }]), 201);
      const [a, b] = await Promise.all([pay('deposit', 6_000_00), pay('deposit', 6_000_00)]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      const [row] = await t.db.select().from(staffDailyLimits).where(eq(staffDailyLimits.staffId, cashier.id));
      expect(row.usedPaise).toBe(6_000_00);
    });

    it('what counts follows the rules: fees count, transfers only when switched on, a staff member can be excused per kind', async () => {
      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 50_000_00 }]), 201);
      await factories(t.db, ref).member({ name: 'Sunita Devi', no: '101002', status: 'pending_approval' });
      await post('/members/101002/fees', { mode: 'cash' }).expect(201); // ₹550: first compulsory deposit ₹500 + passbook ₹50 (no share capital)
      await post('/accounts', { memberNo: '101001', product: 'RD', instalmentPaise: 1_000_00, tenureMonths: 12, mode: 'transfer', sourceAccountNo: 'SB-1001' }).expect(201);
      let me = (await get('/limits/me').expect(200)).body;
      expect(me.usedPaise).toBe(550_00);
      expect(me.byKind).toEqual({ fees: { paise: 50_00, entries: 1 }, deposits: { paise: 500_00, entries: 1 } });

      await rules({ counts: { deposits: false, withdrawals: true, emis: true, loanPayouts: true, fees: true, transfers: true } });
      await pay('deposit', 2_000_00).expect(201); // deposits switched off
      await pay('deposit', 3_000_00, 'transfer', cashierCookie, { accountNo: 'RD-1001-01', sourceAccountNo: 'SB-1001' }).expect(201); // transfers on
      me = (await get('/limits/me').expect(200)).body;
      expect(me.usedPaise).toBe(3_550_00);

      await t.db.update(staff).set({ limitCounts: { deposits: true, withdrawals: false, emis: true, fees: true, transfers: true } }).where(eq(staff.id, cashier.id));
      await pay('withdrawal', 1_000_00).expect(201); // this cashier's withdrawals don't count
      expect((await get('/limits/me').expect(200)).body.usedPaise).toBe(3_550_00);
    });

    it("largest single entry; with enforcement off nothing is blocked but usage is still kept", async () => {
      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 20_000_00 }]), 201);
      await t.db.update(staff).set({ maxSinglePaise: 5_000_00 }).where(eq(staff.id, cashier.id));
      const big = await pay('deposit', 6_000_00).expect(409);
      expect(big.body).toMatchObject({ code: 'LIMIT_SINGLE_ENTRY', message: '₹6,000 is more than your largest single cash entry (₹5,000).' });
      expect((await get('/limits/me').expect(200)).body.maxSinglePaise).toBe(5_000_00);

      await rules({ enforce: false });
      await pay('deposit', 6_000_00).expect(201);
      await pay('deposit', 19_000_00).expect(201);
      expect((await get('/limits/me').expect(200)).body).toMatchObject({ usedPaise: 25_000_00, leftPaise: 0, status: 'exhausted' });
      // Not topped up and not enforced: usage is still recorded.
      const sunil = await signIn(t, 'sunil.b');
      await pay('deposit', 1_000_00, 'cash', sunil).expect(201);
      expect((await get('/limits/me', sunil).expect(200)).body).toMatchObject({ limitPaise: 0, usedPaise: 1_000_00 });
    });

    it('the super admin has no limit; a reversal gives today’s limit back', async () => {
      await pay('deposit', 5_00_000_00, 'cash', adminCookie).expect(201);
      expect((await get('/limits/me', adminCookie).expect(200)).body).toMatchObject({ hasLimit: false, canRequest: false });

      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 10_000_00 }]), 201);
      const dep = await pay('deposit', 7_000_00).expect(201);
      const c = await post('/approvals/challenges', { action: 'txn.reverse', recordId: dep.body.txnNo }, adminCookie).expect(201);
      await post(`/transactions/${dep.body.txnNo}/reverse`, { reason: 'Wrong member', challengeId: c.body.challengeId, otp: '123456' }, adminCookie).expect(200);
      expect((await get('/limits/me').expect(200)).body).toMatchObject({ usedPaise: 0, leftPaise: 10_000_00 });
    });
  });

  describe('top-ups', () => {
    it('several staff at once; the code is bound to exactly that batch', async () => {
      const items = [
        { staffNo: cashier.staffNo, amountPaise: 1_00_000_00 },
        { staffNo: cashier2.staffNo, amountPaise: 50_000_00 },
      ];
      const c = await post('/approvals/challenges', { action: 'limits.topup', recordId: topUpBatchId(items) }, adminCookie).expect(201);
      expect(c.body).toMatchObject({ amountPaise: 1_50_000_00, actionText: `Top up 2 staff · ₹1,50,000: ${cashier.fullName} +₹1,00,000, ${cashier2.fullName} +₹50,000` });
      const changed = await post('/limits/topups', { items: [items[0], { ...items[1], amountPaise: 60_000_00 }], reason: 'Morning top-up', challengeId: c.body.challengeId, otp: '123456' }, adminCookie).expect(403);
      expect(changed.body.code).toBe('APPROVAL_MISMATCH');
      const ok = await post('/limits/topups', { items, reason: 'Morning top-up', source: 'copy_yesterday', challengeId: c.body.challengeId, otp: '123456' }, adminCookie).expect(201);
      expect(ok.body.totalPaise).toBe(1_50_000_00);
      // A second top-up the same day adds to the limit.
      const more = await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 25_000_00 }], { reason: 'RD collection day' }), 201);
      expect(more.body.items[0]).toMatchObject({ addedPaise: 25_000_00, limitPaise: 1_25_000_00 });
    });

    it('checks: amounts, reason, the daily maximum, who can have a limit, a code unless switched off', async () => {
      const bad = await post('/limits/topups', { items: [{ staffNo: cashier.staffNo, amountPaise: 500_00 }], reason: 'no' }, adminCookie).expect(400);
      expect(bad.body.fieldErrors).toEqual({ 'items.0.amountPaise': 'Add at least ₹1,000', reason: 'Say why — it goes in the audit log' });
      expect((await post('/limits/topups', { items: [], reason: 'Morning top-up' }, adminCookie).expect(400)).body.fieldErrors).toEqual({ items: 'Add an amount for at least one person' });
      expect((await post('/limits/topups', { items: [{ staffNo: cashier.staffNo, amountPaise: 10_000_00 }], reason: 'Morning top-up' }, adminCookie).expect(400)).body.code).toBe('APPROVAL_REQUIRED');

      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 2_00_000_00 }]), 201);
      const over = await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 1_50_000_00 }]), 400);
      expect(over.body.fieldErrors).toEqual({ 'items.0.amountPaise': `${cashier.fullName} would go above the ₹3,00,000 daily maximum (add up to ₹1,00,000)` });

      const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
      const off = await createStaff(t.db, ref, { role: 'CASHIER' });
      await disableStaff(t.db, off.id);
      const who = await status(topUp([
        { staffNo: de.staffNo, amountPaise: 10_000_00 },
        { staffNo: admin.staffNo, amountPaise: 10_000_00 },
        { staffNo: off.staffNo, amountPaise: 10_000_00 },
        { staffNo: 'STF-999', amountPaise: 10_000_00 },
      ]), 400);
      expect(who.body.fieldErrors).toEqual({
        'items.0.staffNo': `${de.fullName} can't post cash entries`,
        'items.1.staffNo': `${admin.fullName} has no daily limit`,
        'items.2.staffNo': `${off.fullName}'s account is disabled`,
        'items.3.staffNo': 'No staff member STF-999',
      });

      await rules({ requireOtp: false });
      await post('/limits/topups', { items: [{ staffNo: cashier2.staffNo, amountPaise: 10_000_00 }], reason: 'Morning top-up' }, adminCookie).expect(201);
      const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'limits.topped_up'), eq(auditLog.recordId, cashier2.staffNo)));
      expect(audit.otpVerified).toBe(false);
    });

    it('a batch naming someone twice, a malformed batch id, an unknown request', async () => {
      const twice = await post('/limits/topups', { items: [{ staffNo: cashier.staffNo, amountPaise: 10_000_00 }, { staffNo: cashier.staffNo, amountPaise: 5_000_00 }], reason: 'Morning top-up' }, adminCookie).expect(400);
      expect(twice.body.fieldErrors).toEqual({ 'items.1.staffNo': `${cashier.fullName} is in the list twice` });
      const bad = await post('/approvals/challenges', { action: 'limits.topup', recordId: 'STF-101=abc' }, adminCookie).expect(400);
      expect(bad.body.fieldErrors).toEqual({ recordId: 'Not a top-up: use "STF-004=5000000;STF-009=2500000"' });
      const unknown = await post('/limits/topups', { items: [{ staffNo: cashier.staffNo, amountPaise: 10_000_00 }], reason: 'Morning top-up', requestId: '00000000-0000-7000-8000-000000000000' }, adminCookie).expect(400);
      expect(unknown.body.fieldErrors).toEqual({ requestId: 'Unknown request' });
    });

    it('who can top up: the super admin; branch managers only when the rules allow, for their branch, up to their daily total', async () => {
      const managerCookie = await signIn(t, 'priya.s');
      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 10_000_00 }], {}, cashierCookie), 403);
      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 10_000_00 }], {}, managerCookie), 403);
      await get('/limits/today', managerCookie).expect(403);

      await rules({ topUpBy: 'superadmin_and_bm', bmTopUpCapPaise: 50_000_00 });
      expect((await get('/limits/today', managerCookie).expect(200)).body.staff.map((s: { staffNo: string }) => s.staffNo)).toEqual([cashier.staffNo]); // own branch only
      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 40_000_00 }], {}, managerCookie), 201);
      const other = await status(topUp([{ staffNo: cashier2.staffNo, amountPaise: 5_000_00 }], {}, managerCookie), 400);
      expect(other.body.fieldErrors).toEqual({ 'items.0.staffNo': `${cashier2.fullName} is not in your branch` });
      const cap = await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 20_000_00 }], {}, managerCookie), 400);
      expect(cap.body).toMatchObject({ code: 'TOPUP_CAP', message: 'Branch managers can top up ₹50,000 a day in all; ₹10,000 is left for today.' });
      // Their own limit is the super admin's to give.
      const self = await status(topUp([{ staffNo: manager.staffNo, amountPaise: 5_000_00 }], {}, managerCookie), 400);
      expect(self.body.fieldErrors).toEqual({ 'items.0.staffNo': "You can't top up your own limit" });
      // Requests: only their own branch's; a decline needs no note.
      const fromBadli = await post('/limits/requests', { amountPaise: 10_000_00, message: 'Need more for the evening' }, await signIn(t, 'sunil.b')).expect(201);
      await post(`/limits/requests/${fromBadli.body.id}/decline`, {}, managerCookie).expect(404);
      const fromHo = await post('/limits/requests', { amountPaise: 10_000_00, message: 'Need more for the evening' }).expect(201);
      expect((await post(`/limits/requests/${fromHo.body.id}/decline`, {}, managerCookie).expect(200)).body.status).toBe('declined');
    });
  });

  describe('extra-limit requests', () => {
    it('a cashier asks; the super admin approves with a top-up (any amount) or declines', async () => {
      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 10_000_00 }]), 201);
      t.clock.set('2026-11-12T15:55:00+05:30');
      cashierCookie = await signIn(t, 'meena.k');
      adminCookie = await signIn(t, 'krishna.v');
      const r = await post('/limits/requests', { amountPaise: 50_000_00, message: '14 members are waiting to deposit RD instalments.' }).expect(201);
      expect(r.body).toMatchObject({ amountPaise: 50_000_00, status: 'pending', at: '2026-11-12T10:25:00.000Z' });
      expect((await post('/limits/requests', { amountPaise: 10_000_00, message: 'Another one for the afternoon' }).expect(409)).body).toMatchObject({
        code: 'REQUEST_PENDING',
        message: 'You already have a request waiting (₹50,000).',
      });
      expect((await get('/limits/me').expect(200)).body.request).toMatchObject({ id: r.body.id, amountPaise: 50_000_00, status: 'pending' });
      const today = (await get('/limits/today', adminCookie).expect(200)).body;
      expect(today.requests).toEqual([
        expect.objectContaining({ id: r.body.id, staff: expect.objectContaining({ staffNo: cashier.staffNo }), amountPaise: 50_000_00, message: '14 members are waiting to deposit RD instalments.', usedPaise: 0, limitPaise: 10_000_00 }),
      ]);
      expect(today.totals.pending).toEqual({ count: 1, paise: 50_000_00, oldestAt: '2026-11-12T10:25:00.000Z' });

      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 40_000_00 }], { requestId: r.body.id, reason: 'RD collection day' }), 201);
      const me = (await get('/limits/me').expect(200)).body;
      expect(me).toMatchObject({ limitPaise: 50_000_00, request: null });

      const r2 = await post('/limits/requests', { amountPaise: 25_000_00, message: 'Six EMIs left to collect in Siraspur' }).expect(201);
      expect((await post(`/limits/requests/${r2.body.id}/decline`, { note: 'Use UPI for the rest' }, cashierCookie).expect(403)).body.code).toBe('FORBIDDEN');
      const d = await post(`/limits/requests/${r2.body.id}/decline`, { note: 'Use UPI for the rest' }, adminCookie).expect(200);
      expect(d.body).toMatchObject({ id: r2.body.id, status: 'declined' });
      await post(`/limits/requests/${r2.body.id}/decline`, {}, adminCookie).expect(409);
      await post('/limits/requests/00000000-0000-7000-8000-000000000000/decline', {}, adminCookie).expect(404);
      const approveDeclined = await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 5_000_00 }], { requestId: r2.body.id }), 409);
      expect(approveDeclined.body.code).toBe('REQUEST_DECIDED');
      const wrongPerson = await post('/limits/requests', { amountPaise: 10_000_00, message: 'Sunil needs a little more' }, await signIn(t, 'sunil.b')).expect(201);
      expect((await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 5_000_00 }], { requestId: wrongPerson.body.id }), 400)).body.fieldErrors).toEqual({ requestId: 'That request is for someone else' });
      const log = (await get('/limits/today', adminCookie).expect(200)).body.log.map((l: { kind: string }) => l.kind);
      expect(log).toEqual(['topup', 'request', 'topup', 'request', 'request']);
    });

    it('pending requests are listed oldest first; two at the same moment make one request', async () => {
      const [a, b] = await Promise.all([
        post('/limits/requests', { amountPaise: 10_000_00, message: 'Meena needs more for RD day' }),
        post('/limits/requests', { amountPaise: 15_000_00, message: 'Meena needs more for RD day' }),
      ]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      expect([a, b].find((r) => r.status === 409)!.body.code).toBe('REQUEST_PENDING');
      t.clock.set('2026-11-12T10:05:00+05:30');
      await post('/limits/requests', { amountPaise: 20_000_00, message: 'Sunil needs more for EMIs' }, await signIn(t, 'sunil.b')).expect(201);
      const today = (await get('/limits/today', adminCookie).expect(200)).body;
      expect(today.requests.map((r: { staff: { staffNo: string } }) => r.staff.staffNo)).toEqual([cashier.staffNo, cashier2.staffNo]);
      expect(today.totals.pending).toMatchObject({ count: 2, oldestAt: '2026-11-12T04:30:00.000Z' });
      expect(today.staff.find((x: { staffNo: string }) => x.staffNo === cashier2.staffNo).pendingRequest).toMatchObject({ amountPaise: 20_000_00 });
    });

    it('requests can be switched off, per person or for everyone; amounts and messages are checked', async () => {
      const bad = await post('/limits/requests', { amountPaise: 1_000_00, message: 'short' }).expect(400);
      expect(bad.body.fieldErrors).toEqual({ amountPaise: 'Ask for at least ₹5,000', message: 'Tell the super admin why (at least 10 characters)' });
      expect((await post('/limits/requests', { amountPaise: 4_00_000_00, message: 'A very large request indeed' }).expect(400)).body.fieldErrors).toEqual({ amountPaise: 'The daily maximum is ₹3,00,000' });
      await t.db.update(staff).set({ canRequestMore: false }).where(eq(staff.id, cashier.id));
      expect((await post('/limits/requests', { amountPaise: 10_000_00, message: 'Members are waiting' }).expect(403)).body.message).toBe("You can't request extra limit. Ask the super admin.");
      expect((await get('/limits/me').expect(200)).body.canRequest).toBe(false);
      await t.db.update(staff).set({ canRequestMore: true }).where(eq(staff.id, cashier.id));
      await rules({ allowRequests: false });
      expect((await post('/limits/requests', { amountPaise: 10_000_00, message: 'Members are waiting' }).expect(403)).body.message).toBe('Extra-limit requests are switched off. Ask the super admin.');
      expect((await post('/limits/requests', { amountPaise: 10_000_00, message: 'Members are waiting' }, adminCookie).expect(403)).body.message).toBe("You don't have a daily limit.");
    });
  });

  describe('Daily Top-up screen and history', () => {
    it('today: totals, every cash staff member with yesterday and today, status, the log', async () => {
      t.clock.set('2026-11-11T10:00:00+05:30');
      adminCookie = await signIn(t, 'krishna.v');
      cashierCookie = await signIn(t, 'meena.k');
      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 1_00_000_00 }]), 201);
      t.clock.set('2026-11-12T10:00:00+05:30');
      adminCookie = await signIn(t, 'krishna.v');
      cashierCookie = await signIn(t, 'meena.k');
      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 10_000_00 }]), 201);
      await pay('deposit', 9_500_00).expect(201);

      const { body } = await get('/limits/today', adminCookie).expect(200);
      expect(body.date).toBe('2026-11-12');
      expect(body.rules).toMatchObject({ maxTopUpPaise: 3_00_000_00, resetAt: '23:59', requireOtp: true, allowRequests: true, warnAtPercent: 90, enforce: true });
      expect(body.totals).toEqual({ allottedPaise: 10_000_00, staff: 1, topUps: 1, usedPaise: 9_500_00, leftPaise: 500_00, pending: { count: 0, paise: 0, oldestAt: null } });
      expect(body.yesterday).toEqual({ date: '2026-11-11', allottedPaise: 1_00_000_00, usedPaise: 0 });
      expect(body.staff.map((s: { staffNo: string; status: string }) => [s.staffNo, s.status])).toEqual([
        [cashier.staffNo, 'almost_used'],
        [cashier2.staffNo, 'not_topped_up'],
        [manager.staffNo, 'not_topped_up'],
      ]);
      expect(body.staff[0]).toMatchObject({
        fullName: cashier.fullName,
        role: 'Cashier',
        branch: 'Head Office, Badli',
        yesterday: { limitPaise: 1_00_000_00, usedPaise: 0 },
        today: { limitPaise: 10_000_00, usedPaise: 9_500_00, leftPaise: 500_00, topUps: 1 },
        maxSinglePaise: null,
        pendingRequest: null,
      });
      expect(body.log).toEqual([expect.objectContaining({ kind: 'topup', staff: expect.objectContaining({ staffNo: cashier.staffNo }), amountPaise: 10_000_00, reason: 'Morning top-up', by: admin.fullName })]);
      await get('/limits/today').expect(403);
    });

    it('a society with nobody to top up yet; the seeded defaults apply if the rules row is missing', async () => {
      ref = await resetDb(t.db);
      await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'solo.admin' });
      const solo = await signIn(t, 'solo.admin');
      await t.db.delete(limitRules);
      const { body } = await get('/limits/today', solo).expect(200);
      expect(body.staff).toEqual([]);
      expect(body.totals).toEqual({ allottedPaise: 0, staff: 0, topUps: 0, usedPaise: 0, leftPaise: 0, pending: { count: 0, paise: 0, oldestAt: null } });
      expect(body.yesterday).toEqual({ date: null, allottedPaise: 0, usedPaise: 0 });
      expect(body.rules).toMatchObject({ enforce: true, maxTopUpPaise: 3_00_000_00, requireOtp: true, warnAtPercent: 90 });
    });

    it("history: a staff member's days (their own, or for whoever tops up)", async () => {
      for (const [day, amount] of [['2026-11-10', 50_000_00], ['2026-11-11', 60_000_00], ['2026-11-12', 70_000_00]] as const) {
        t.clock.set(`${day}T10:00:00+05:30`);
        adminCookie = await signIn(t, 'krishna.v');
        await status(topUp([{ staffNo: cashier.staffNo, amountPaise: amount }]), 201);
      }
      cashierCookie = await signIn(t, 'meena.k');
      await pay('deposit', 2_000_00).expect(201);
      const h = await get(`/limits/staff/${cashier.staffNo}/history?days=2`).expect(200);
      expect(h.body).toEqual({
        staffNo: cashier.staffNo,
        days: [
          { date: '2026-11-11', limitPaise: 60_000_00, usedPaise: 0 },
          { date: '2026-11-12', limitPaise: 70_000_00, usedPaise: 2_000_00 },
        ],
      });
      expect((await get(`/limits/staff/${cashier.staffNo}/history`, adminCookie).expect(200)).body.days).toHaveLength(3);
      await get(`/limits/staff/${cashier.staffNo}/history`, await signIn(t, 'sunil.b')).expect(403);
      await get('/limits/staff/STF-999/history', adminCookie).expect(404);
    });

    it("the cashier dashboard shows today's work limit", async () => {
      await status(topUp([{ staffNo: cashier.staffNo, amountPaise: 10_000_00 }]), 201);
      await pay('deposit', 2_500_00).expect(201);
      const { body } = await get('/dashboard/my-counter').expect(200);
      expect(body.workLimit).toEqual({ limitPaise: 10_000_00, usedPaise: 2_500_00, leftPaise: 7_500_00, status: 'on_duty', warn: false, request: null });
      const r = await get('/dashboard/my-counter', adminCookie).expect(200);
      expect(r.body.workLimit).toBeNull();
      const req = await post('/limits/requests', { amountPaise: 10_000_00, message: 'Members waiting at the counter' }).expect(201);
      expect((await get('/dashboard/my-counter').expect(200)).body.workLimit.request).toEqual({ id: req.body.id, amountPaise: 10_000_00 });
    });
  });
});
