import { and, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { auditLog } from '../src/modules/audit/audit.schema';
import { dayBooks } from '../src/modules/daybook/daybook.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { limitsNotEnforced } from './helpers/limits';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/**
 * Day book and day end (PRD §5.27, §6.7; decision D12 in docs/DECISIONS.md): entries are dated by
 * the India calendar date; the cashier counts the cash, the super admin approves with a code, and
 * that closes the date: nothing more can be posted to it unless the super admin reopens it (today only).
 */
describe('Day book and day end', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: TestStaff;
  let meena: TestStaff;
  let rahul: TestStaff;
  let adminCookie: string;
  let meenaCookie: string;
  let rahulCookie: string;

  const api = (method: 'get' | 'post', path: string, cookie: string, body?: object) => {
    const r = t.request()[method](`/api/v1${path}`).set('Cookie', cookie);
    return method === 'post' ? r.send(body ?? {}) : r;
  };
  /** Moves the clock and signs everyone in again (sessions expire after 30 idle minutes). */
  const at = async (iso: string) => {
    t.clock.set(iso);
    [adminCookie, meenaCookie, rahulCookie] = await Promise.all([signIn(t, 'krishna.v'), signIn(t, 'meena.k'), signIn(t, 'rahul.s')]);
  };
  const pay = (kind: 'deposit' | 'withdrawal', accountNo: string, amountPaise: number, cookie = meenaCookie, mode = 'cash', extra: object = {}) =>
    api('post', '/transactions', cookie, { kind, accountNo, amountPaise, mode, ...(mode === 'cash' ? {} : { reference: 'UPI-778899' }), ...extra });
  const book = (query = '', cookie = adminCookie) => api('get', `/day-book${query}`, cookie);
  const count = (date: string, countedCashPaise: number, note?: string, cookie = meenaCookie) => api('post', `/day-book/${date}/count`, cookie, { countedCashPaise, note });
  const challenge = (action: string, recordId: string, cookie = adminCookie) => api('post', '/approvals/challenges', cookie, { action, recordId });
  const approve = async (date: string, cookie = adminCookie) => {
    const c = await challenge('daybook.approve', date, cookie).expect(201);
    return api('post', `/day-book/${date}/approve`, cookie, { challengeId: c.body.challengeId, otp: '123456' });
  };
  const reopen = async (date: string, reason: string) => {
    const c = await challenge('daybook.reopen', date).expect(201);
    return api('post', `/day-book/${date}/reopen`, adminCookie, { challengeId: c.body.challengeId, otp: '123456', reason });
  };
  const audits = (action: string) => t.db.select().from(auditLog).where(and(eq(auditLog.action, action), eq(auditLog.module, 'daybook')));

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T09:30:00+05:30');
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    meena = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    rahul = await createStaff(t.db, ref, { role: 'CASHIER', username: 'rahul.s', branch: 'BADLI' });
    adminCookie = await signIn(t, 'krishna.v');
    meenaCookie = await signIn(t, 'meena.k');
    rahulCookie = await signIn(t, 'rahul.s');
    const f = factories(t.db, ref);
    const ramesh = await f.member({ name: 'Ramesh Kumar Gupta', no: 'JSV-M-0412' });
    const kavita = await f.member({ name: 'Kavita Rani', no: 'JSV-M-1019' });
    await f.account(ramesh.id, { product: 'SB', balance: 10_000, no: 'SB-0412' });
    await f.account(kavita.id, { product: 'RD', balance: 0, no: 'RD-1019-01' });
    await f.account(kavita.id, { product: 'SB', balance: 1_00_000, no: 'SB-1019' });
  });

  it('lists every voucher of the day with the cash position, totals by head and filters', async () => {
    await at('2026-11-11T11:00:00+05:30');
    await pay('deposit', 'SB-0412', 5_000_00).expect(201); // yesterday: becomes today's opening cash
    await at('2026-11-12T10:02:00+05:30');
    await pay('deposit', 'RD-1019-01', 2_000_00).expect(201);
    await at('2026-11-12T10:15:00+05:30');
    await pay('withdrawal', 'SB-0412', 1_500_00).expect(201);
    await at('2026-11-12T11:00:00+05:30');
    await pay('deposit', 'SB-0412', 3_000_00, rahulCookie, 'upi').expect(201);

    const r = await book('?date=2026-11-12').expect(200);
    expect(r.body).toMatchObject({
      date: '2026-11-12',
      label: 'Thu, 12 Nov 2026',
      isToday: true,
      status: 'open',
      closedAt: null,
      closedBy: null,
      cash: { openingPaise: 5_000_00, inPaise: 2_000_00, outPaise: 1_500_00, expectedClosingPaise: 5_500_00, countedPaise: null, differencePaise: null },
      previous: { date: '2026-11-11', label: 'Wed, 11 Nov 2026' },
      receipts: { totalPaise: 5_000_00, count: 2, cashPaise: 2_000_00 },
      payments: { totalPaise: 1_500_00, count: 1, cashPaise: 1_500_00 },
      can: { count: true, approve: false, reopen: false },
    });
    expect(r.body.entries).toHaveLength(3);
    expect(r.body.entries[0]).toMatchObject({
      time: '10:02 AM',
      voucher: 'RCPT-2026-27-000002',
      member: { memberNo: 'JSV-M-1019', fullName: 'Kavita Rani' },
      head: 'Recurring deposits',
      detail: 'RD instalment',
      mode: 'cash',
      receiptPaise: 2_000_00,
      paymentPaise: 0,
      staff: { staffNo: meena.staffNo, fullName: meena.fullName },
      branch: { code: 'HO', name: 'Head Office, Badli' },
      reversed: null,
    });
    expect(r.body.entries[1]).toMatchObject({ voucher: 'PAY-2026-27-000001', head: 'Savings', detail: 'Savings withdrawal', receiptPaise: 0, paymentPaise: 1_500_00 });
    expect(r.body.entries[2]).toMatchObject({ detail: 'Savings deposit · UPI', mode: 'upi', branch: { code: 'BADLI', name: 'Badli Branch' } });
    const savings = r.body.totalsByHead.find((h: { head: string }) => h.head === 'Savings');
    expect(savings).toEqual({ head: 'Savings', receiptsPaise: 3_000_00, receiptsCount: 1, paymentsPaise: 1_500_00, paymentsCount: 1 });
    expect(r.body.totalsByHead.map((h: { head: string }) => h.head)).toContain('Admission & fees');
    expect(r.body.options.days.slice(0, 2)).toMatchObject([
      { date: '2026-11-12', label: 'Thu, 12 Nov 2026', status: 'open', entries: 3 },
      { date: '2026-11-11', status: 'open', entries: 1 },
    ]);
    expect(r.body.options.staff.map((s: { staffNo: string }) => s.staffNo).sort()).toEqual([meena.staffNo, rahul.staffNo].sort());
    expect(r.body.options.branches).toContainEqual({ code: 'BADLI', name: 'Badli Branch' });
    expect(r.body.options.heads).toContain('EMI collections');

    // Filters narrow the entries and the receipts / payments; the cash position stays society-wide.
    const badli = await book('?date=2026-11-12&branch=BADLI').expect(200);
    expect(badli.body.entries).toHaveLength(1);
    expect(badli.body.receipts).toEqual({ totalPaise: 3_000_00, count: 1, cashPaise: 0 });
    expect(badli.body.cash.expectedClosingPaise).toBe(5_500_00);
    expect(badli.body.filters).toEqual({ branch: 'BADLI', staff: null, head: null, cashOnly: false });
    expect((await book(`?date=2026-11-12&staff=${meena.staffNo}`).expect(200)).body.entries).toHaveLength(2);
    expect((await book('?date=2026-11-12&head=Savings').expect(200)).body.entries).toHaveLength(2);
    const cash = await book('?date=2026-11-12&cashOnly=true').expect(200);
    expect(cash.body.entries.map((e: { mode: string }) => e.mode)).toEqual(['cash', 'cash']);

    // Without a date: today. A bad date or head is a 400.
    expect((await book('').expect(200)).body.date).toBe('2026-11-12');
    await book('?date=2026-02-30').expect(400);
    await book('?head=Lottery').expect(400);
  });

  it('the cashier counts the cash; a difference needs a note; not ahead of the day', async () => {
    await pay('deposit', 'SB-0412', 2_000_00).expect(201);
    const missing = await count('2026-11-12', 1_900_00).expect(400);
    expect(missing.body.fieldErrors).toEqual({ note: "Say why the cash doesn't match (at least 5 characters)" });

    const short = await count('2026-11-12', 1_900_00, 'One ₹100 note missing').expect(200);
    expect(short.body).toMatchObject({ status: 'counted', cash: { expectedClosingPaise: 2_000_00, countedPaise: 1_900_00, differencePaise: -100_00 }, signOff: { counted: { by: { fullName: meena.fullName }, differenceText: '₹100 short', note: 'One ₹100 note missing' } } });
    const matched = await count('2026-11-12', 2_000_00).expect(200);
    expect(matched.body).toMatchObject({ status: 'counted', cash: { countedPaise: 2_000_00, differencePaise: 0 }, signOff: { counted: { differenceText: 'matched', note: null } } });
    expect(await audits('daybook.counted')).toHaveLength(2);

    await count('2026-11-13', 0).expect(400);
    const agent = await createStaff(t.db, ref, { role: 'RECOVERY_AGENT', username: 'sandeep.r' });
    const agentCookie = await signIn(t, agent.username);
    await count('2026-11-12', 2_000_00, undefined, agentCookie).expect(403);
    await book('', agentCookie).expect(403);
  });

  it('the super admin approves with a code, which closes the day: no more entries for that date', async () => {
    await pay('deposit', 'SB-0412', 2_000_00).expect(201);
    const early = await challenge('daybook.approve', '2026-11-12').expect(409);
    expect(early.body.code).toBe('DAY_NOT_COUNTED');
    await count('2026-11-12', 2_000_00).expect(200);
    await challenge('daybook.approve', '2026-11-12', meenaCookie).expect(403);

    await at('2026-11-12T19:02:00+05:30');
    const c = await challenge('daybook.approve', '2026-11-12').expect(201);
    expect(c.body).toMatchObject({ amountPaise: 2_000_00, actionText: 'Approve the day book for Thu, 12 Nov 2026 · closing cash ₹2,000 (matched)' });
    const r = await api('post', '/day-book/2026-11-12/approve', adminCookie, { challengeId: c.body.challengeId, otp: '123456' }).expect(200);
    expect(r.body).toMatchObject({ status: 'approved', closedAt: '7:02 PM', closedBy: admin.fullName, signOff: { approved: { by: { fullName: admin.fullName }, otpVerified: true } }, can: { count: false, approve: false, reopen: true } });
    const [row] = await t.db.select().from(dayBooks).where(eq(dayBooks.businessDate, '2026-11-12'));
    expect(row).toMatchObject({ status: 'approved', countedCashPaise: 2_000_00, approvedByStaffId: admin.id });
    const [a] = await audits('daybook.approved');
    expect(a).toMatchObject({ otpVerified: true, recordId: '2026-11-12', actorName: admin.fullName });

    const late = await pay('deposit', 'SB-0412', 500_00).expect(409);
    expect(late.body).toMatchObject({ code: 'DAY_CLOSED', message: 'The day book for 12 Nov 2026 is approved, so the day is closed. Ask the super admin to reopen it to post more entries.' });
    await pay('deposit', 'SB-0412', 500_00, meenaCookie, 'upi').expect(409);
    expect((await count('2026-11-12', 2_000_00).expect(409)).body.code).toBe('DAY_CLOSED');
    expect((await book('', meenaCookie).expect(200)).body.can).toEqual({ count: false, approve: false, reopen: false });

    // The next day is a new date: posting works.
    await at('2026-11-13T10:00:00+05:30');
    await pay('deposit', 'SB-0412', 500_00).expect(201);
    expect((await book('').expect(200)).body.cash).toMatchObject({ openingPaise: 2_000_00, inPaise: 500_00 });
  });

  it('approval is refused when entries were posted after the count; counting again fixes it', async () => {
    await pay('deposit', 'SB-0412', 2_000_00).expect(201);
    await count('2026-11-12', 2_000_00).expect(200);
    await pay('deposit', 'SB-0412', 300_00).expect(201);
    const r = await approve('2026-11-12');
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'DAY_CHANGED', message: 'Entries were posted after the cash was counted (expected cash is now ₹2,300). Count the cash again.' });
    await count('2026-11-12', 2_300_00).expect(200);
    expect((await approve('2026-11-12')).status).toBe(200);
  });

  it('a held withdrawal waiting for its countersign is not in the day book and cannot be countersigned into a closed day', async () => {
    const manager = await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s' });
    const managerCookie = await signIn(t, manager.username);
    const held = await pay('withdrawal', 'SB-1019', 60_000_00, meenaCookie, 'neft').expect(202);
    expect((await book('').expect(200)).body.entries).toHaveLength(0);
    await count('2026-11-12', 0).expect(200);
    expect((await approve('2026-11-12')).status).toBe(200);
    const c = await challenge('txn.countersign', held.body.txnNo, managerCookie).expect(201);
    const cs = await api('post', `/transactions/${held.body.txnNo}/countersign`, managerCookie, { challengeId: c.body.challengeId, otp: '123456' }).expect(409);
    expect(cs.body.code).toBe('DAY_CLOSED');
  });

  it("reopening needs a reason and a code, and only today's day can be reopened", async () => {
    await pay('deposit', 'SB-0412', 2_000_00).expect(201);
    await count('2026-11-12', 2_000_00).expect(200);
    expect((await approve('2026-11-12')).status).toBe(200);

    await at('2026-11-12T19:30:00+05:30');
    const c = await challenge('daybook.reopen', '2026-11-12').expect(201);
    expect(c.body.actionText).toBe('Reopen the day book for Thu, 12 Nov 2026 so more entries can be posted');
    const noReason = await api('post', '/day-book/2026-11-12/reopen', adminCookie, { challengeId: c.body.challengeId, otp: '123456', reason: 'late' }).expect(400);
    expect(noReason.body.fieldErrors.reason).toBe('Give a reason (at least 5 characters) for the audit log.');
    const r = await api('post', '/day-book/2026-11-12/reopen', adminCookie, { challengeId: c.body.challengeId, otp: '123456', reason: 'EMI brought in after closing' }).expect(200);
    expect(r.body).toMatchObject({ status: 'open', closedAt: null, cash: { countedPaise: null }, signOff: { counted: null, approved: null, reopened: { by: { fullName: admin.fullName }, at: '12 Nov 2026, 7:30 PM', reason: 'EMI brought in after closing' } } });
    const [a] = await audits('daybook.reopened');
    expect(a).toMatchObject({ otpVerified: true, reason: 'EMI brought in after closing' });

    await pay('deposit', 'SB-0412', 700_00).expect(201);
    await count('2026-11-12', 2_700_00).expect(200);
    expect((await approve('2026-11-12')).status).toBe(200);

    await at('2026-11-13T09:00:00+05:30');
    const past = await challenge('daybook.reopen', '2026-11-12').expect(409);
    expect(past.body).toMatchObject({ code: 'DAY_PAST', message: "Only today's day book can be reopened: entries can only be posted to today." });
    await challenge('daybook.reopen', '2026-11-13').expect(409); // not closed
  });

  it('a past day: its vouchers, counting and approving it late, and the closing carried into the next opening', async () => {
    await at('2026-11-11T12:00:00+05:30');
    await pay('deposit', 'SB-0412', 4_000_00).expect(201);
    await at('2026-11-12T09:15:00+05:30');
    const r = await book('?date=2026-11-11').expect(200);
    expect(r.body).toMatchObject({ isToday: false, status: 'open', cash: { openingPaise: 0, expectedClosingPaise: 4_000_00 }, previous: null });
    await count('2026-11-11', 4_000_00).expect(200);
    expect((await approve('2026-11-11')).status).toBe(200);
    const today = await book('').expect(200);
    expect(today.body).toMatchObject({ cash: { openingPaise: 4_000_00 }, previous: { date: '2026-11-11', status: 'approved', countedPaise: 4_000_00 } });
    expect(today.body.options.days[1]).toMatchObject({ date: '2026-11-11', status: 'approved' });
  });

  it('a reversal shows on the day it is posted, under the head it undoes; the closed day keeps its totals', async () => {
    await at('2026-11-11T12:00:00+05:30');
    const d = await pay('deposit', 'SB-0412', 1_000_00).expect(201);
    await count('2026-11-11', 1_000_00).expect(200);
    expect((await approve('2026-11-11')).status).toBe(200);

    await at('2026-11-12T10:00:00+05:30');
    const c = await challenge('txn.reverse', d.body.txnNo).expect(201);
    await api('post', `/transactions/${d.body.txnNo}/reverse`, adminCookie, { reason: 'Posted to the wrong member', challengeId: c.body.challengeId, otp: '123456' }).expect(200);

    const today = await book('').expect(200);
    expect(today.body.entries).toHaveLength(1);
    expect(today.body.entries[0]).toMatchObject({ voucher: 'REV-2026-27-000001', head: 'Savings', detail: 'Reversal of RCPT-2026-27-000001', receiptPaise: 0, paymentPaise: 1_000_00 });
    expect(today.body.cash).toMatchObject({ openingPaise: 1_000_00, outPaise: 1_000_00, expectedClosingPaise: 0 });
    const closed = await book('?date=2026-11-11').expect(200);
    expect(closed.body.receipts.totalPaise).toBe(1_000_00);
    expect(closed.body.entries[0].reversed).toEqual({ voucher: 'REV-2026-27-000001', date: '2026-11-12' });
  });

  it('exports the filtered day book as CSV', async () => {
    await pay('deposit', 'SB-0412', 2_000_00).expect(201);
    await pay('deposit', 'SB-0412', 3_000_00, rahulCookie, 'upi').expect(201);
    const r = await api('get', '/day-book/export.csv?date=2026-11-12&branch=HO', meenaCookie).expect(200);
    expect(r.headers['content-type']).toContain('text/csv');
    expect(r.headers['content-disposition']).toBe('attachment; filename="day-book-2026-11-12.csv"');
    const lines = r.text.trim().split(/\r?\n/);
    expect(lines[0]).toBe('Time,Voucher,Member ID,Member,Head,Detail,Mode,Receipt (₹),Payment (₹),Staff,Branch');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('RCPT-2026-27-000001');
    expect(lines[1]).toContain('2000');
  });
});
