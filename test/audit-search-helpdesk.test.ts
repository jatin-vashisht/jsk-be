import { eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { auditLog } from '../src/modules/audit/audit.schema';
import { OutboxDispatcher } from '../src/modules/notifications/dispatcher.service';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { limitsNotEnforced } from './helpers/limits';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Module 15: the Audit Log screen (PRD §5.28), global search (§4.1, §5.35) and the help desk (§5.34, DEC-13). */
describe('Audit log, search and help desk', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: TestStaff;
  let cashier: TestStaff;
  const cookies: Record<string, string> = {};

  const get = (who: string, path: string) => t.request().get(`/api/v1${path}`).set('Cookie', cookies[who]);
  const send = (who: string, method: 'post' | 'patch', path: string, body: object = {}) => t.request()[method](`/api/v1${path}`).set('Cookie', cookies[who]).send(body);

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    await createStaff(t.db, ref, { role: 'DATA_ENTRY', username: 'pooja.r' });
    await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s', branch: 'BADLI' });
    for (const u of ['krishna.v', 'meena.k', 'pooja.r', 'priya.s']) cookies[u] = await signIn(t, u);
    const f = factories(t.db, ref);
    const ramesh = await f.member({ name: 'Ramesh Kumar Gupta', no: 'JSV-M-0412' });
    await f.account(ramesh.id, { product: 'SB', balance: 10_000, no: 'SB-0412' });
    const other = await f.member({ name: 'Rameshwar Dayal', no: 'JSV-M-1077', branch: 'BADLI' });
    await f.account(other.id, { product: 'RD', balance: 3_000, no: 'RD-1077-01', branch: 'BADLI' });
    await f.loan(ramesh.id, { issuedOn: '2026-10-12', firstDue: '2026-11-05' });
  });

  describe('Audit Log', () => {
    it('lists every action in words, newest first, with who, record, module, OTP and device; search and filters', async () => {
      await send('meena.k', 'post', '/transactions', { kind: 'deposit', accountNo: 'SB-0412', amountPaise: 2_000_00, mode: 'cash' }).expect(201);
      await send('meena.k', 'post', '/day-book/2026-11-12/count', { countedCashPaise: 2_000_00 }).expect(200);
      const c = await send('krishna.v', 'post', '/approvals/challenges', { action: 'daybook.approve', recordId: '2026-11-12' }).expect(201);
      await send('krishna.v', 'post', '/day-book/2026-11-12/approve', { challengeId: c.body.challengeId, otp: '123456' }).expect(200);

      const r = await get('krishna.v', '/audit').expect(200);
      expect(r.body.items[0]).toMatchObject({ action: 'Approved day book · closing cash ₹2,000', code: 'daybook.approved', record: '2026-11-12', module: 'Day book', moduleCode: 'daybook', otp: true, who: { name: admin.fullName, role: 'Super Admin', type: 'staff' } });
      expect(r.body.items[1]).toMatchObject({ action: 'Counted cash · matched', who: { name: cashier.fullName, role: 'Cashier' }, otp: false });
      expect(r.body.items.find((i: { code: string }) => i.code === 'txn.posted')).toMatchObject({ action: 'Deposit ₹2,000', module: 'Transactions', record: 'TXN-200001' });
      expect(r.body.items.find((i: { code: string }) => i.code === 'auth.login.succeeded')).toMatchObject({ action: 'Signed in (password + OTP)', module: 'Login' });
      expect(r.body.modules).toContainEqual({ code: 'daybook', label: 'Day book' });
      expect(r.body.pageSize).toBe(25);

      expect((await get('krishna.v', '/audit?module=daybook').expect(200)).body.total).toBe(2);
      expect((await get('krishna.v', '/audit?otp=true').expect(200)).body.items.every((i: { otp: boolean }) => i.otp)).toBe(true);
      expect((await get('krishna.v', `/audit?q=${encodeURIComponent(cashier.fullName)}`).expect(200)).body.items.every((i: { who: { name: string } }) => i.who.name === cashier.fullName)).toBe(true);
      expect((await get('krishna.v', '/audit?q=TXN-200001').expect(200)).body.total).toBe(1);
      // Audit rows are stamped by the database clock (real time), so the date filters are checked against the real date.
      const realToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
      expect((await get('krishna.v', '/audit?from=2099-01-01').expect(200)).body.total).toBe(0);
      expect((await get('krishna.v', '/audit?to=2000-01-01').expect(200)).body.total).toBe(0);
      expect((await get('krishna.v', `/audit?from=${realToday}&to=${realToday}`).expect(200)).body.total).toBeGreaterThan(5);
      expect((await get('krishna.v', '/audit?pageSize=10&page=2').expect(200)).body.page).toBe(2);
      await get('krishna.v', '/audit?pageSize=7').expect(400);
    });

    it('exports the filtered log as CSV, and the export itself is logged; only the super admin sees it', async () => {
      const csv = await get('krishna.v', '/audit/export.csv?module=auth').expect(200);
      expect(csv.headers['content-disposition']).toBe('attachment; filename="audit-log-2026-11-12.csv"');
      const lines = csv.text.trim().split('\n');
      expect(lines[0]).toBe('When,Who,Role,Action,Record,Module,OTP,Device,Reason,Code');
      expect(lines.slice(1).every((l) => l.includes(',Login,'))).toBe(true);
      const [logged] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'export.downloaded'));
      expect(logged).toMatchObject({ recordId: 'audit-log-2026-11-12.csv', after: { path: '/audit/export.csv', filters: { module: 'auth' } } });
      await get('meena.k', '/audit').expect(403);
      await get('priya.s', '/audit/export.csv').expect(403);
    });
  });

  describe('Search', () => {
    it('finds members, loans, transactions and accounts by name, member ID, mobile, loan, receipt and account numbers', async () => {
      const d = await send('meena.k', 'post', '/transactions', { kind: 'deposit', accountNo: 'SB-0412', amountPaise: 1_500_00, mode: 'upi', reference: 'UPI-445566' }).expect(201);
      const r = await get('krishna.v', '/search?q=ramesh').expect(200);
      expect(r.body.counts).toEqual({ Members: 2, Loans: 1, Transactions: 1, Accounts: 2 });
      expect(r.body.total).toBe(6);
      expect(r.body.groups.Members[0]).toMatchObject({ group: 'Members', id: 'JSV-M-0412', title: 'Ramesh Kumar Gupta', href: '/members/JSV-M-0412', badge: { label: 'Active', tone: 'success' } });
      expect(r.body.groups.Members[0].cols[0]).toMatch(/^\+91 \d{5} \d{5}$/);
      expect(r.body.groups.Loans[0]).toMatchObject({ title: 'LN-2026-0001', name: 'Ramesh Kumar Gupta', href: '/loans/LN-2026-0001', badge: { label: 'Active' } });
      expect(r.body.groups.Transactions[0]).toMatchObject({ id: d.body.txnNo, title: `${d.body.receiptNo} · Deposit`, amount: { value: '₹1,500', tone: 'success' }, badge: { label: 'Received' }, date: '2026-11-12' });
      expect(r.body.groups.Accounts.map((a: { id: string }) => a.id).sort()).toEqual(['RD-1077-01', 'SB-0412']);

      expect((await get('krishna.v', `/search?q=${d.body.receiptNo}`).expect(200)).body.counts.Transactions).toBe(1);
      expect((await get('krishna.v', '/search?q=UPI-4455').expect(200)).body.counts.Transactions).toBe(1);
      expect((await get('krishna.v', '/search?q=LN-2026-0001').expect(200)).body.counts.Loans).toBe(1);
      expect((await get('krishna.v', '/search?q=RD-1077').expect(200)).body.groups.Accounts[0]).toMatchObject({ href: '/members/JSV-M-1077/passbook' });
      const [m] = (await get('krishna.v', '/search?q=JSV-M-0412').expect(200)).body.groups.Members;
      const mob = m.cols[0].replace(/\D/g, '').slice(2);
      expect((await get('krishna.v', `/search?q=${mob.slice(-6)}`).expect(200)).body.groups.Members[0].id).toBe('JSV-M-0412');
      expect((await get('krishna.v', '/search?q=ramesh&branch=BADLI').expect(200)).body.counts).toMatchObject({ Members: 1, Accounts: 1 });
      expect((await get('krishna.v', '/search?q=ramesh&type=members').expect(200)).body.groups.Loans).toEqual([]);
      expect((await get('krishna.v', '/search?q=ramesh&type=members').expect(200)).body.counts.Loans).toBe(1);
    });

    it('quick results: 5 per group; at least 2 characters; groups you cannot see are left out', async () => {
      const f = factories(t.db, ref);
      for (let i = 0; i < 7; i++) await f.member({ name: `Sharma ${i}` });
      const s = await get('krishna.v', '/search/suggest?q=sharma').expect(200);
      expect(s.body.groups.Members).toHaveLength(5);
      expect(s.body.counts.Members).toBe(7);
      expect((await get('krishna.v', '/search/suggest?q=s').expect(400)).body.fieldErrors).toEqual({ q: 'Type at least 2 characters to search' });
      const de = await get('pooja.r', '/search?q=ramesh').expect(200); // data entry: members only
      expect(de.body.counts).toEqual({ Members: 2, Loans: null, Transactions: null, Accounts: 2 });
      expect(de.body.groups.Loans).toEqual([]);
    });
  });

  describe('Help desk', () => {
    const ticket = { category: 'wrong_entry', subject: 'Deposit posted to the wrong member', ref: 'TXN-200001', details: 'I posted ₹2,000 to Ramesh by mistake; it was for Rameshwar.' };

    it('a cashier raises a ticket (the super admin is told), sees only their own; the super admin answers and resolves it', async () => {
      const r = await send('meena.k', 'post', '/tickets', ticket).expect(201);
      expect(r.body).toMatchObject({ ticketNo: 'TKT-1001', categoryLabel: 'Wrong entry / reversal', status: 'open', statusLabel: 'Open', raisedBy: { fullName: cashier.fullName }, thread: [], canManage: false });
      await send('meena.k', 'post', '/tickets', { ...ticket, subject: 'Second one' }).expect(201);
      await send('priya.s', 'post', '/tickets', { ...ticket, category: 'login_access', subject: 'Locked out of the counter PC' }).expect(201);
      await t.app.get(OutboxDispatcher).runOnce();
      expect((await get('krishna.v', '/notifications').expect(200)).body.items.map((i: { title: string }) => i.title)).toContain('New ticket TKT-1001: Deposit posted to the wrong member');

      const mine = await get('meena.k', '/tickets').expect(200);
      expect(mine.body.items.map((i: { ticketNo: string }) => i.ticketNo).sort()).toEqual(['TKT-1001', 'TKT-1002']);
      expect(mine.body).toMatchObject({ counts: { open: 2, resolved: 0 }, canManage: false });
      await get('meena.k', '/tickets/TKT-1003').expect(404); // not hers
      expect((await get('krishna.v', '/tickets').expect(200)).body.items).toHaveLength(3);

      await send('meena.k', 'patch', '/tickets/TKT-1001', { status: 'resolved' }).expect(403);
      const answered = await send('krishna.v', 'patch', '/tickets/TKT-1001', { status: 'in_progress', comment: 'Reversing it now.' }).expect(200);
      expect(answered.body).toMatchObject({ status: 'in_progress', statusLabel: 'In progress', thread: [{ by: { fullName: admin.fullName }, body: 'Reversing it now.', staffSide: true }] });
      await send('krishna.v', 'patch', '/tickets/TKT-1001', { status: 'resolved' }).expect(200);
      await t.app.get(OutboxDispatcher).runOnce();
      const bell = (await get('meena.k', '/notifications').expect(200)).body.items.map((i: { title: string }) => i.title);
      expect(bell).toEqual(expect.arrayContaining(['Ticket TKT-1001 · In progress', 'Ticket TKT-1001 · Resolved']));
      expect((await get('meena.k', '/tickets?status=resolved').expect(200)).body.items.map((i: { ticketNo: string }) => i.ticketNo)).toEqual(['TKT-1001']);

      // Replying to a resolved ticket reopens it.
      const reply = await send('meena.k', 'post', '/tickets/TKT-1001/comments', { body: 'Still showing on his passbook.' }).expect(201);
      expect(reply.body).toMatchObject({ status: 'open', thread: [{ body: 'Reversing it now.' }, { body: 'Still showing on his passbook.', staffSide: false }] });
      const audit = await t.db.select().from(auditLog).where(eq(auditLog.module, 'helpdesk'));
      expect(audit.map((a) => a.action).sort()).toEqual(['ticket.commented', 'ticket.raised', 'ticket.raised', 'ticket.raised', 'ticket.status_changed', 'ticket.status_changed']);
    });

    it('checks the form like the dialog, and refuses Aadhaar numbers in tickets', async () => {
      const bad = await send('meena.k', 'post', '/tickets', { category: 'nope', subject: '', details: 'short' }).expect(400);
      expect(bad.body.fieldErrors).toMatchObject({ category: 'Choose a category', subject: 'Add a subject', details: 'Describe the problem (at least 20 characters)' });
      const aadhaar = await send('meena.k', 'post', '/tickets', { ...ticket, details: 'Member Aadhaar 4521 8890 7731 is wrong on his profile, please fix.' }).expect(400);
      expect(aadhaar.body.fieldErrors.details).toBe("Don't include Aadhaar numbers: remove the 12-digit number");
      await send('meena.k', 'post', '/tickets', { ...ticket, details: 'Mobile 9811045672 receipt RCPT-2026-27-000123 is fine to mention here.' }).expect(201);
      await get('meena.k', '/tickets/12').expect(400);
    });
  });
});
