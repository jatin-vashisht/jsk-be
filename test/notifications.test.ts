import { Queue } from 'bullmq';
import { and, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { Mailer } from '../src/infra/mail/mailer';
import { redisConnection, QUEUE_NAME } from '../src/infra/queue/queue';
import { guarantorNotices } from '../src/modules/loans/loans.schema';
import { members } from '../src/modules/members/members.schema';
import { limitRules, societySettings } from '../src/modules/settings/settings.schema';
import { staffDailyLimits } from '../src/modules/limits/limits.schema';
import { MailDelivery, OutboxDispatcher } from '../src/modules/notifications/dispatcher.service';
import { JobsService } from '../src/modules/notifications/jobs.service';
import { jobRuns, notifications, outboxEvents } from '../src/modules/notifications/notifications.schema';
import { Notify } from '../src/modules/notifications/notify';
import { staffNotificationPreferences } from '../src/modules/staff/staff.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { limitsNotEnforced } from './helpers/limits';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

const MAILPIT = `http://localhost:${process.env.MAILPIT_UI_PORT ?? 8025}/api/v1`;
async function mailTo(address: string, subject: string) {
  for (let i = 0; i < 40; i++) {
    const list = (await (await fetch(`${MAILPIT}/messages`)).json()) as { messages: { ID: string; Subject: string; To: { Address: string }[] }[] };
    const hit = list.messages.find((m) => m.Subject === subject && m.To.some((x) => x.Address === address));
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`no email "${subject}" to ${address}`);
}

/**
 * Notifications (PRD §5.36 bell, §7 catalogue; DEC-06): events written in the same transaction as
 * the change, delivered by the worker to the right people (in-app + email per preferences); daily
 * jobs at their time, once a day, catching up after downtime; the real BullMQ worker end to end.
 */
describe('Notifications', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: TestStaff;
  let manager: TestStaff;
  let meena: TestStaff;
  let agent: TestStaff;
  let officer: TestStaff;
  const cookies: Record<string, string> = {};
  let dispatcher: OutboxDispatcher;
  let mail: MailDelivery;
  let jobs: JobsService;

  const api = (method: 'get' | 'post', path: string, who: string, body?: object) => {
    const r = t.request()[method](`/api/v1${path}`).set('Cookie', cookies[who]);
    return method === 'post' ? r.send(body ?? {}) : r;
  };
  const bell = async (who: string, tab = 'all') => (await api('get', `/notifications?tab=${tab}`, who).expect(200)).body;
  const signAll = async () => {
    for (const u of ['krishna.v', 'priya.s', 'meena.k', 'sandeep.r', 'sunita.b']) cookies[u] = await signIn(t, u);
  };
  const at = async (iso: string) => {
    t.clock.set(iso);
    await signAll();
  };
  const emailsFor = (staffId: string) => t.db.select().from(notifications).where(and(eq(notifications.staffId, staffId), eq(notifications.channel, 'email')));

  beforeAll(async () => {
    t = await createTestApp();
    dispatcher = t.app.get(OutboxDispatcher);
    mail = t.app.get(MailDelivery);
    jobs = t.app.get(JobsService);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    manager = await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s' });
    meena = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    agent = await createStaff(t.db, ref, { role: 'RECOVERY_AGENT', username: 'sandeep.r' });
    officer = await createStaff(t.db, ref, { role: 'LOAN_OFFICER', username: 'sunita.b' });
    await signAll();
    const f = factories(t.db, ref);
    const ramesh = await f.member({ name: 'Ramesh Kumar Gupta', no: 'JSV-M-0412' });
    await f.account(ramesh.id, { product: 'SB', balance: 1_00_000, no: 'SB-0412' });
  });

  it('a large withdrawal tells the people who can countersign (never the cashier): bell + email, once', async () => {
    const held = await api('post', '/transactions', 'meena.k', { kind: 'withdrawal', accountNo: 'SB-0412', amountPaise: 60_000_00, mode: 'neft', reference: 'NEFT-1234' }).expect(202);
    expect((await bell('priya.s')).items).toHaveLength(0); // not delivered until the worker runs

    const r = await dispatcher.runOnce();
    expect(r).toMatchObject({ events: 1 });
    expect(r.emails).toHaveLength(2); // branch manager + super admin (email is on by default)
    const b = await bell('priya.s');
    expect(b.items[0]).toMatchObject({
      title: 'Large withdrawal needs your countersign: ₹60,000',
      body: `Ramesh Kumar Gupta · SB-0412 · entered by ${meena.fullName}`,
      module: 'Approvals',
      category: 'approvals',
      link: '/transactions?status=pending',
      group: 'Today',
      time: '12:00 PM',
      read: false,
      actions: null,
    });
    expect(b.counts).toEqual({ all: 1, unread: 1, approvals: 1, loans: 0 });
    expect((await bell('krishna.v')).items).toHaveLength(1);
    expect((await bell('meena.k')).items).toHaveLength(0);
    expect((await api('get', '/notifications/unread-count', 'priya.s').expect(200)).body).toEqual({ unread: 1 });

    for (const id of r.emails) expect(await mail.send(id)).toBe('sent');
    expect(await mail.send(r.emails[0])).toBe('skipped'); // already sent
    await mailTo(manager.email, 'Large withdrawal needs your countersign: ₹60,000');
    const [sent] = await emailsFor(manager.id);
    expect(sent).toMatchObject({ status: 'sent', attempts: 1 });

    const id = b.items[0].id;
    await api('post', `/notifications/${id}/read`, 'meena.k').expect(404); // not hers
    expect((await api('post', `/notifications/${id}/read`, 'priya.s').expect(200)).body).toEqual({ marked: 1 });
    expect((await api('post', `/notifications/${id}/read`, 'priya.s').expect(200)).body).toEqual({ marked: 0 });
    expect((await bell('priya.s', 'unread')).items).toHaveLength(0);
    await api('post', '/notifications/not-a-uuid/read', 'priya.s').expect(400);
    expect((await dispatcher.runOnce()).events).toBe(0);
    expect(held.body.txnNo).toBeTruthy();
  });

  it("each person's preferences decide the channels; read-all; the tabs", async () => {
    await t.db.insert(staffNotificationPreferences).values([
      { staffId: manager.id, eventCode: 'withdrawal', inApp: true, email: false, sms: false },
      { staffId: admin.id, eventCode: 'withdrawal', inApp: false, email: true, sms: false },
    ]);
    await api('post', '/transactions', 'meena.k', { kind: 'withdrawal', accountNo: 'SB-0412', amountPaise: 60_000_00, mode: 'neft', reference: 'NEFT-1234' }).expect(202);
    const r = await dispatcher.runOnce();
    expect(r.emails).toHaveLength(1);
    expect(await emailsFor(manager.id)).toHaveLength(0);
    expect(await emailsFor(admin.id)).toHaveLength(1);
    expect((await bell('priya.s')).items).toHaveLength(1);
    expect((await bell('krishna.v')).items).toHaveLength(0);
    expect((await bell('priya.s', 'loans')).items).toHaveLength(0);
    expect((await bell('priya.s', 'approvals')).total).toBe(1);
    expect((await api('post', '/notifications/read-all', 'priya.s').expect(200)).body).toEqual({ marked: 1 });
    expect((await api('get', '/notifications/unread-count', 'priya.s').expect(200)).body).toEqual({ unread: 0 });
    await api('get', '/notifications?tab=everything', 'priya.s').expect(400);
  });

  it('an extra-limit request reaches whoever tops up, with Approve / Decline while it waits; the answer goes back', async () => {
    await t.db.update(limitRules).set({ enforce: true });
    const req = await api('post', '/limits/requests', 'meena.k', { amountPaise: 50_000_00, message: 'RD collection day, many deposits' }).expect(201);
    await dispatcher.runOnce();
    const a = await bell('krishna.v');
    expect(a.items[0]).toMatchObject({ title: `${meena.fullName} asked for ₹50,000 more limit`, module: 'Daily limits', body: 'RD collection day, many deposits', actions: { kind: 'limit_request', requestId: req.body.id } });
    expect((await bell('priya.s')).items).toHaveLength(0); // branch managers don't top up unless the rules say so
    expect((await bell('krishna.v', 'approvals')).total).toBe(1);

    await api('post', `/limits/requests/${req.body.id}/decline`, 'krishna.v', { note: 'Not today' }).expect(200);
    await dispatcher.runOnce();
    expect((await bell('meena.k')).items[0]).toMatchObject({ title: 'Your extra limit request was declined', body: `Declined by ${admin.fullName}.`, link: '/dashboard' });
    expect((await bell('krishna.v')).items[0].actions).toBeNull(); // decided: no more inline buttons
  });

  it('warns whoever tops up when a cashier crosses the warning level, and again when the limit is used up', async () => {
    await t.db.update(limitRules).set({ enforce: true });
    await t.db.insert(staffDailyLimits).values({ staffId: meena.id, businessDate: '2026-11-12', limitPaise: 10_000_00 });
    const dep = (paise: number) => api('post', '/transactions', 'meena.k', { kind: 'deposit', accountNo: 'SB-0412', amountPaise: paise, mode: 'cash' }).expect(201);
    await dep(8_000_00);
    await dep(1_000_00); // 90%
    await dep(500_00); // 95%: no second warning
    await dep(500_00); // 100%
    await dispatcher.runOnce();
    const titles = (await bell('krishna.v')).items.map((i: { title: string }) => i.title);
    expect(titles).toEqual([`${meena.fullName} has used all of today's limit`, `${meena.fullName} has used 90% of today's limit`]);
  });

  it('a new member waits for whoever approves members; a loan for whoever approves loans; the decision goes to the loan officer', async () => {
    const reg = await api('post', '/members', 'meena.k', {
      fullName: 'Test Kumar Singh', guardianName: 'Ram Kumar Singh', dateOfBirth: '1988-05-20', gender: 'male', occupation: 'Shopkeeper', mobile: '9811045672',
      email: 'test.singh@example.com', aadhaar: '4521 8890 7731', pan: 'abcps1234k', addressLine: 'H.No. 12, Gali 4', locality: 'Badli', city: 'Delhi', state: 'Delhi', pinCode: '110042',
      membershipType: 'ordinary', shares: 2, nomineeName: 'Sunita Singh', nomineeRelation: 'spouse', bankAccount: '30451234567', ifsc: 'sbin0001234', bankName: 'State Bank of India', declaration: true,
    }).expect(201);
    await dispatcher.runOnce();
    const m = (await bell('priya.s')).items[0];
    expect(m).toMatchObject({ title: 'New member waiting for approval', body: `Test Kumar Singh (${reg.body.member.memberNo}) · registered by ${meena.fullName}`, link: `/members/${reg.body.member.memberNo}` });
    expect((await bell('sandeep.r')).items).toHaveLength(0);

    // Loan: apply (officer) → block funds → waiting for approval → approve (manager) → back to the officer.
    const f = factories(t.db, ref);
    const g1 = await f.member({ name: 'Sunita Devi', no: 'JSV-M-1002' });
    await f.account(g1.id, { product: 'FD', balance: 1_00_000, no: 'FD-1002-01' });
    const g2 = await f.member({ name: 'Mohan Lal', no: 'JSV-M-1003' });
    await f.account(g2.id, { product: 'SB', balance: 60_000, no: 'SB-1003' });
    const [ramesh] = await t.db.select().from(members).where(eq(members.memberNo, 'JSV-M-0412'));
    await f.account(ramesh.id, { product: 'CD', balance: 50_000, no: 'CD-0412' });
    const loan = await api('post', '/loans', 'sunita.b', { memberNo: 'JSV-M-0412', schemeCode: 'PERSONAL', purpose: 'Shop repairs', amountPaise: 1_00_000_00, tenureMonths: 12, emiDay: 5, guarantors: ['JSV-M-1002', 'JSV-M-1003'], submit: true }).expect(201);
    await api('post', `/loans/${loan.body.loanNo}/blocks`, 'sunita.b', {
      blocks: [
        { memberNo: 'JSV-M-1002', accountNo: 'FD-1002-01', amountPaise: 20_000_00 },
        { memberNo: 'JSV-M-1003', accountNo: 'SB-1003', amountPaise: 20_000_00 },
      ],
    }).expect(200);
    await dispatcher.runOnce();
    expect((await bell('priya.s')).items[0]).toMatchObject({ title: `Loan ${loan.body.loanNo} is waiting for approval`, body: `Ramesh Kumar Gupta · ₹1,00,000 · guarantor funds blocked by ${officer.fullName}`, module: 'Approvals' });
    const c = await api('post', '/approvals/challenges', 'priya.s', { action: 'loan.approve', recordId: loan.body.loanNo }).expect(201);
    await api('post', `/loans/${loan.body.loanNo}/approve`, 'priya.s', { challengeId: c.body.challengeId, otp: '123456' }).expect(200);
    await dispatcher.runOnce();
    expect((await bell('sunita.b')).items[0]).toMatchObject({ title: `${loan.body.loanNo} approved: ready to issue`, module: 'Loans' });
    expect((await bell('sunita.b', 'loans')).total).toBe(1);
  });

  it('the day book: counted → the super admin is told it is ready; approved → the cashier who counted', async () => {
    await api('post', '/transactions', 'meena.k', { kind: 'deposit', accountNo: 'SB-0412', amountPaise: 2_000_00, mode: 'cash' }).expect(201);
    await api('post', '/day-book/2026-11-12/count', 'meena.k', { countedCashPaise: 2_000_00 }).expect(200);
    await dispatcher.runOnce();
    expect((await bell('krishna.v')).items[0]).toMatchObject({ title: 'Day book for Thu, 12 Nov is ready — closing cash matched', link: '/reports/day-book?date=2026-11-12', category: 'approvals' });
    const c = await api('post', '/approvals/challenges', 'krishna.v', { action: 'daybook.approve', recordId: '2026-11-12' }).expect(201);
    await api('post', '/day-book/2026-11-12/approve', 'krishna.v', { challengeId: c.body.challengeId, otp: '123456' }).expect(200);
    await dispatcher.runOnce();
    expect((await bell('meena.k')).items[0]).toMatchObject({ title: 'Day book for Thu, 12 Nov approved — the day is closed', body: `Closing cash ₹2,000 · approved by ${admin.fullName}`, module: 'Day book' });
  });

  it('an event belongs to its transaction: a change that rolls back sends nothing; a bad event does not block the others', async () => {
    const notify = t.app.get(Notify);
    await expect(
      t.db.transaction(async (tx) => {
        await notify.emit(tx, { type: 'member.registered', memberNo: 'JSV-M-9999', memberName: 'Nobody', byName: 'Test' });
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(await t.db.select().from(outboxEvents)).toHaveLength(0);

    await t.db.insert(outboxEvents).values({ type: 'broken', payload: { type: 'loan.decided', toStaffId: 'not-a-uuid' } });
    await notify.emit(t.db, { type: 'member.registered', memberNo: 'JSV-M-0412', memberName: 'Ramesh', byName: 'Test' }, 'once');
    await notify.emit(t.db, { type: 'member.registered', memberNo: 'JSV-M-0412', memberName: 'Ramesh', byName: 'Test' }, 'once'); // same key: stored once
    const r = await dispatcher.runOnce();
    expect(r.events).toBe(2);
    const rows = await t.db.select().from(outboxEvents);
    expect(rows.find((x) => x.type === 'broken')).toMatchObject({ dispatchedAt: null, attempts: 1 });
    expect(rows.find((x) => x.type === 'member.registered')?.dispatchedAt).not.toBeNull();
    expect((await bell('priya.s')).items).toHaveLength(1);
  });

  it('daily jobs: the overdue scan at 11 AM once a day (with guarantor letters), the 7 PM summary, the cash summary when switched on, catching up after downtime', async () => {
    const f = factories(t.db, ref);
    const borrower = await f.member({ name: 'Harish Kumar', no: 'JSV-M-1066' });
    const g1 = await f.member({ name: 'Sunita Devi', no: 'JSV-M-1002' });
    const g2 = await f.member({ name: 'Mohan Lal', no: 'JSV-M-1003' });
    const { loan } = await f.loan(borrower.id, { issuedOn: '2026-08-12', firstDue: '2026-09-05', paidCount: 1 }); // EMI of 5 Oct unpaid: 38 days by 12 Nov
    await f.guarantor(loan.id, g1.id);
    await f.guarantor(loan.id, g2.id);
    await t.db.update(societySettings).set({ branchCashSummary: true, branchCashSummaryAt: '18:00' });

    await at('2026-11-12T10:59:00+05:30');
    expect(await jobs.tick()).toEqual([]);
    await at('2026-11-12T11:00:00+05:30');
    expect(await jobs.tick()).toEqual(['overdue-scan']);
    expect(await jobs.tick()).toEqual([]);
    expect(await t.db.select().from(guarantorNotices)).toHaveLength(2);
    await dispatcher.runOnce();
    for (const who of ['sandeep.r', 'priya.s', 'krishna.v']) {
      expect((await bell(who, 'loans')).items[0]).toMatchObject({ title: '1 more loan is now 30+ days overdue — guarantors to be notified', body: `${loan.loanNo} (Harish Kumar). 2 guarantor letters recorded for printing.`, link: '/recovery-map' });
    }
    expect((await bell('meena.k')).items).toHaveLength(0);

    // The worker was down at 6 PM and 7 PM: both run when it comes back.
    await api('post', '/transactions', 'meena.k', { kind: 'deposit', accountNo: 'SB-0412', amountPaise: 1_500_00, mode: 'cash' }).expect(201);
    await at('2026-11-12T19:20:00+05:30');
    expect(await jobs.tick()).toEqual(['cash-summary', 'daily-summary']);
    const r = await dispatcher.runOnce();
    expect(r.events).toBe(2);
    const adminMail = (await emailsFor(admin.id)).find((e) => e.title === 'Daily summary · Thu, 12 Nov')!;
    expect(adminMail.body).toContain('Society: 1 entries · ₹1,500 in · ₹0 out');
    expect(adminMail.body).toContain('Day book: not closed yet');
    const meenaMail = (await emailsFor(meena.id)).find((e) => e.title === 'Daily summary · Thu, 12 Nov')!;
    expect(meenaMail.body).toBe('Your entries: 1 · ₹1,500 in · ₹0 out');
    expect((await bell('meena.k')).items).toHaveLength(0); // the summary is email only by default
    const cash = (await emailsFor(manager.id)).find((e) => e.title.startsWith('Cash summary'))!;
    expect(cash.title).toBe('Cash summary · Head Office, Badli · Thu, 12 Nov');
    expect(cash.body).toBe(`Cash in ₹1,500 · cash out ₹0 · net ₹1,500\n${meena.fullName}: 1 entries · ₹1,500 in · ₹0 out`);

    // Next day: the same loan is still behind but was already announced; letters aren't repeated.
    await at('2026-11-13T11:05:00+05:30');
    expect(await jobs.tick()).toEqual(['overdue-scan']);
    expect((await dispatcher.runOnce()).events).toBe(0);
    expect(await t.db.select().from(guarantorNotices)).toHaveLength(2);
    expect((await t.db.select().from(jobRuns)).map((j) => `${j.name} ${j.runKey}`).sort()).toEqual([
      'cash-summary 2026-11-12',
      'daily-summary 2026-11-12',
      'overdue-scan 2026-11-12',
      'overdue-scan 2026-11-13',
    ]);
  });

  it("the summary follows each person's choice and shows their limit and the day book status", async () => {
    await t.db.insert(staffDailyLimits).values({ staffId: meena.id, businessDate: '2026-11-12', limitPaise: 10_000_00, usedPaise: 2_500_00 });
    await t.db.insert(staffNotificationPreferences).values([
      { staffId: manager.id, eventCode: 'summary', inApp: true, email: false, sms: false },
      { staffId: agent.id, eventCode: 'summary', inApp: false, email: false, sms: false },
    ]);
    await api('post', '/day-book/2026-11-12/count', 'meena.k', { countedCashPaise: 0 }).expect(200);
    await at('2026-11-12T19:00:00+05:30');
    expect(await jobs.tick()).toEqual(['overdue-scan', 'daily-summary']);
    await dispatcher.runOnce();
    expect((await emailsFor(meena.id)).find((e) => e.title.startsWith('Daily summary'))!.body).toBe('Your entries: 0 · ₹0 in · ₹0 out\nDaily limit: ₹2,500 used of ₹10,000');
    expect((await emailsFor(admin.id)).find((e) => e.title.startsWith('Daily summary'))!.body).toContain('Day book: cash counted, waiting for approval');
    expect((await emailsFor(manager.id)).filter((e) => e.title.startsWith('Daily summary'))).toHaveLength(0);
    expect((await bell('priya.s')).items.map((i: { title: string }) => i.title)).toContain('Daily summary · Thu, 12 Nov');
    expect(await emailsFor(agent.id)).toHaveLength(0);
    expect((await bell('sandeep.r')).items).toHaveLength(0);
  });

  it('with the guarantor alert switched off, loans are announced to staff but no letters are recorded', async () => {
    const f = factories(t.db, ref);
    const borrower = await f.member({ name: 'Harish Kumar', no: 'JSV-M-1066' });
    const g1 = await f.member({ name: 'Sunita Devi', no: 'JSV-M-1002' });
    const { loan } = await f.loan(borrower.id, { issuedOn: '2026-08-12', firstDue: '2026-09-05', paidCount: 1 });
    await f.guarantor(loan.id, g1.id);
    await t.db.update(societySettings).set({ guarantorAlert: false });
    await at('2026-11-12T11:00:00+05:30');
    expect(await jobs.tick()).toEqual(['overdue-scan']);
    expect(await t.db.select().from(guarantorNotices)).toHaveLength(0);
    await dispatcher.runOnce();
    expect((await bell('sandeep.r')).items[0].body).toBe(`${loan.loanNo} (Harish Kumar).`);
  });

  it('an email that fails is retried by the queue and marked failed after 5 attempts', async () => {
    const failing = await createTestApp({ now: '2026-11-12T12:00:00+05:30', overrides: [{ provide: Mailer, useValue: { send: async () => Promise.reject(new Error('SMTP down')) } }] });
    try {
      const d = failing.app.get(MailDelivery);
      await api('post', '/transactions', 'meena.k', { kind: 'withdrawal', accountNo: 'SB-0412', amountPaise: 60_000_00, mode: 'neft', reference: 'NEFT-1234' }).expect(202);
      const { emails } = await failing.app.get(OutboxDispatcher).runOnce();
      const id = emails[0];
      for (let i = 1; i <= 4; i++) await expect(d.send(id)).rejects.toThrow('SMTP down');
      expect((await t.db.select().from(notifications).where(eq(notifications.id, id)))[0]).toMatchObject({ status: 'queued', attempts: 4, error: 'SMTP down' });
      await expect(d.send(id)).rejects.toThrow('SMTP down');
      expect((await t.db.select().from(notifications).where(eq(notifications.id, id)))[0]).toMatchObject({ status: 'failed', attempts: 5 });
      expect(await d.send(id)).toBe('skipped');
      // Queued emails whose job was lost are found again by the sweep.
      failing.clock.set('2026-11-12T12:10:00+05:30');
      expect(await d.stale()).toEqual([emails[1]]);
    } finally {
      await failing.close();
    }
  });

  it('the real worker (BullMQ on Redis) delivers events and emails by itself', async () => {
    const saved = process.env.WORKER_ENABLED;
    process.env.WORKER_ENABLED = 'true';
    const live = await createTestApp();
    process.env.WORKER_ENABLED = saved;
    try {
      await api('post', '/transactions', 'meena.k', { kind: 'withdrawal', accountNo: 'SB-0412', amountPaise: 70_000_00, mode: 'neft', reference: 'NEFT-5678' }).expect(202);
      let items: { title: string }[] = [];
      for (let i = 0; i < 60 && !items.length; i++) {
        await new Promise((r) => setTimeout(r, 250));
        items = (await bell('priya.s')).items;
      }
      expect(items[0]?.title).toBe('Large withdrawal needs your countersign: ₹70,000');
      await mailTo(manager.email, 'Large withdrawal needs your countersign: ₹70,000');
    } finally {
      await live.close();
      const q = new Queue(QUEUE_NAME, { connection: redisConnection(process.env.REDIS_URL!), prefix: process.env.QUEUE_PREFIX });
      await q.obliterate({ force: true });
      await q.close();
    }
  });
});
