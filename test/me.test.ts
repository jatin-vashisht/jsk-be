import { and, desc, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { auditLog } from '../src/modules/audit/audit.schema';
import { knownDevices } from '../src/modules/auth/auth.schema';
import { staff, staffCredentials } from '../src/modules/staff/staff.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { createStaff, signIn, TEST_PASSWORD, type TestStaff } from './helpers/staff';

/** Settings → Your account (PRD §5.33 a–c): My profile, Security & login, Where you're signed in, Notifications. */
const ME = '/api/v1/me';
const MAILPIT = `http://localhost:${process.env.MAILPIT_UI_PORT ?? 8025}/api/v1`;
const CHROME_WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

type Mail = { ID: string; Subject: string; To: { Address: string }[] };
async function mailsTo(address: string, subject: string): Promise<Mail[]> {
  const list = (await (await fetch(`${MAILPIT}/messages?limit=200`)).json()) as { messages: Mail[] };
  return list.messages.filter((m) => m.Subject === subject && m.To.some((x) => x.Address === address));
}
async function waitForMail(address: string, subject: string): Promise<{ Text: string }> {
  for (let i = 0; i < 30; i++) {
    const [hit] = await mailsTo(address, subject);
    if (hit) return (await (await fetch(`${MAILPIT}/message/${hit.ID}`)).json()) as { Text: string };
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no "${subject}" email to ${address}`);
}
const settle = () => new Promise((r) => setTimeout(r, 400)); // alert emails are sent in the background

describe('Your account (/me)', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: TestStaff;
  let cashier: TestStaff;
  let cashierCookie: string;

  const get = (path: string, cookie = cashierCookie) => t.request().get(`${ME}${path}`).set('Cookie', cookie);
  const patch = (path: string, body: unknown, cookie = cashierCookie) => t.request().patch(`${ME}${path}`).set('Cookie', cookie).send(body as object);
  const lastAudit = async (action: string) => (await t.db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(desc(auditLog.at)).limit(1))[0];

  /** Password + OTP sign-in from a given browser, keeping the device cookie like a real browser would. */
  async function login(username: string, opts: { ua?: string; device?: string } = {}) {
    const headers: Record<string, string> = { 'User-Agent': opts.ua ?? CHROME_WINDOWS };
    if (opts.device) headers.Cookie = `jsk_did=${opts.device}`;
    const start = await t.request().post('/api/v1/auth/staff/login').set(headers).send({ login: username, password: TEST_PASSWORD }).expect(200);
    const verify = await t.request().post('/api/v1/auth/staff/otp/verify').set(headers).send({ challengeId: start.body.challengeId, code: '123456' }).expect(200);
    const cookies = ([] as string[]).concat(verify.headers['set-cookie'] ?? []);
    const sid = cookies.find((c) => c.startsWith('jsk_sid='))!.split(';')[0];
    const did = cookies.find((c) => c.startsWith('jsk_did='));
    return { cookie: sid, device: did ? did.split(';')[0].slice('jsk_did='.length) : undefined, deviceSetCookie: did };
  }

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k', branch: 'BADLI' });
    cashierCookie = await signIn(t, 'meena.k');
  });

  describe('My profile', () => {
    it('shows my details, read-only role and branch, and the start pages I can use', async () => {
      await t.db.update(staff).set({ joiningDate: '2019-04-01', nameOnReceipts: 'M. Kumari (Cashier)' }).where(eq(staff.id, cashier.id));
      const { body } = await get('/profile').expect(200);
      expect(body).toEqual({
        staffNo: cashier.staffNo,
        username: 'meena.k',
        fullName: cashier.fullName,
        nameOnReceipts: 'M. Kumari (Cashier)',
        mobile: cashier.mobile,
        email: 'meena.k@jsk.test',
        role: { code: 'CASHIER', name: 'Cashier' },
        branch: { id: ref.branches.BADLI, name: 'Badli Branch' },
        joiningDate: '2019-04-01',
        language: 'en',
        startPage: 'dashboard',
        photoUrl: null,
        options: {
          language: [
            { value: 'en', label: 'English', available: true },
            { value: 'hi', label: 'हिन्दी (Hindi)', available: false },
          ],
          startPage: [
            { value: 'dashboard', label: 'Dashboard' },
            { value: 'members', label: 'Members' },
            { value: 'loans', label: 'Loans' },
            { value: 'transactions', label: 'Transactions' },
          ],
        },
      });
    });

    it('a data entry operator can only start on pages they can open', async () => {
      const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
      const cookie = await signIn(t, de.username);
      const { body } = await get('/profile', cookie).expect(200);
      expect(body.options.startPage.map((o: { value: string }) => o.value)).toEqual(['dashboard', 'members']);
      const refused = await patch('/profile', { startPage: 'loans' }, cookie).expect(400);
      expect(refused.body.fieldErrors).toEqual({ startPage: "You can't open Loans" });
      await patch('/profile', { startPage: 'members' }, cookie).expect(200);
    });

    it('saves my changes (role and branch can’t be changed here) and audits them', async () => {
      const { body } = await patch('/profile', {
        fullName: '  Meena Kumari  ',
        nameOnReceipts: 'M. Kumari (Cashier)',
        mobile: '9811012345',
        startPage: 'transactions',
        role: 'SUPER_ADMIN',
        branchId: ref.branches.HO,
      }).expect(200);
      expect(body).toMatchObject({ fullName: 'Meena Kumari', nameOnReceipts: 'M. Kumari (Cashier)', mobile: '9811012345', startPage: 'transactions', role: { code: 'CASHIER' }, branch: { id: ref.branches.BADLI } });
      const me = await t.request().get('/api/v1/auth/me').set('Cookie', cashierCookie).expect(200);
      expect(me.body.user).toMatchObject({ fullName: 'Meena Kumari', startPage: 'transactions', role: { code: 'CASHIER' } });

      const a = await lastAudit('staff.self_updated');
      expect(a.actorId).toBe(cashier.id);
      expect(a.recordId).toBe(cashier.staffNo);
      expect(a.before).toEqual({ fullName: cashier.fullName, nameOnReceipts: null, mobile: cashier.mobile, startPage: 'dashboard' });
      expect(a.after).toEqual({ fullName: 'Meena Kumari', nameOnReceipts: 'M. Kumari (Cashier)', mobile: '9811012345', startPage: 'transactions' });

      const cleared = await patch('/profile', { nameOnReceipts: '' }).expect(200);
      expect(cleared.body.nameOnReceipts).toBeNull();
    });

    it('shows the screen messages for wrong values', async () => {
      const { body } = await patch('/profile', { fullName: 'ab', nameOnReceipts: 'x'.repeat(41), mobile: '12345', email: 'meena@', language: 'hi', startPage: 'reports' }).expect(400);
      expect(body.fieldErrors).toEqual({
        fullName: 'Enter your full name',
        nameOnReceipts: 'Keep it under 40 characters',
        mobile: 'Enter a 10-digit mobile starting with 6–9',
        email: 'Enter a valid email',
        language: 'Hindi is coming soon',
        startPage: 'Pick a start page',
      });
      const noEmail = await patch('/profile', { email: '  ' }).expect(400);
      expect(noEmail.body.fieldErrors).toEqual({ email: 'Enter your email (sign-in codes are sent here)' });
      const empty = await patch('/profile', {}).expect(400);
      expect(empty.body.code).toBe('NOTHING_TO_UPDATE');
    });

    it('changing my email: must be unused, sign-in codes go to the new address, and the old address is told', async () => {
      await fetch(`${MAILPIT}/messages`, { method: 'DELETE' });
      const taken = await patch('/profile', { email: 'KRISHNA.V@jsk.test' }).expect(409);
      expect(taken.body.fieldErrors).toEqual({ email: 'Another staff member already uses this email' });

      const { body } = await patch('/profile', { email: 'Meena.New@JSK.test' }).expect(200);
      expect(body.email).toBe('meena.new@jsk.test');
      const notice = await waitForMail('meena.k@jsk.test', 'Your JSK sign-in email was changed');
      expect(notice.Text).toContain('m•••@jsk.test');
      const start = await t.request().post('/api/v1/auth/staff/login').send({ login: 'meena.k', password: TEST_PASSWORD }).expect(200);
      expect(start.body.destinationMasked).toBe('m•••@jsk.test');
      const a = await lastAudit('staff.self_updated');
      expect(a.before).toEqual({ email: 'meena.k@jsk.test' });
      expect(a.after).toEqual({ email: 'meena.new@jsk.test' });
    });

    it('saving the same values again writes nothing to the audit log', async () => {
      const { body } = await patch('/profile', { fullName: cashier.fullName, email: 'MEENA.K@jsk.test', startPage: 'dashboard' }).expect(200);
      expect(body.fullName).toBe(cashier.fullName);
      expect(await lastAudit('staff.self_updated')).toBeUndefined();
    });

    it('needs a session, and a pending temporary password blocks it', async () => {
      await t.request().get(`${ME}/profile`).expect(401);
      await t.db.update(staffCredentials).set({ mustChange: true }).where(eq(staffCredentials.staffId, cashier.id));
      const r = await get('/profile').expect(403);
      expect(r.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    });
  });

  describe('Security & login', () => {
    it('shows password age, two-step login (always on, by email) and sign-in alerts', async () => {
      await t.db.update(staffCredentials).set({ changedAt: new Date('2026-10-01T10:00:00+05:30') }).where(eq(staffCredentials.staffId, cashier.id));
      const { body } = await get('/security').expect(200);
      expect(body).toEqual({
        password: { changedAt: new Date('2026-10-01T10:00:00+05:30').toISOString(), daysSinceChange: 42, changeEveryDays: 90, temporary: false },
        twoStepLogin: { enabled: true, required: true, channel: 'email', sentTo: 'm•••@jsk.test' },
        signInAlerts: { enabled: true, channel: 'email' },
        topUpOtp: null,
      });
      const adminView = await get('/security', await signIn(t, 'krishna.v')).expect(200);
      expect(adminView.body.topUpOtp).toBe(true);
    });

    it('a password change resets the age to 0 days', async () => {
      await t.request().post('/api/v1/auth/password/change').set('Cookie', cashierCookie).send({ current: TEST_PASSWORD, next: 'Newpass@2026', confirm: 'Newpass@2026' }).expect(200);
      const { body } = await get('/security').expect(200);
      expect(body.password).toMatchObject({ daysSinceChange: 0, changedAt: new Date('2026-11-12T12:00:00+05:30').toISOString() });
    });

    it('sign-in alerts can be switched off; two-step login cannot', async () => {
      const { body } = await patch('/security', { signInAlerts: false }).expect(200);
      expect(body.signInAlerts.enabled).toBe(false);
      const a = await lastAudit('staff.security_updated');
      expect(a.before).toEqual({ signInAlerts: true });
      expect(a.after).toEqual({ signInAlerts: false });

      const off = await patch('/security', { twoStepLogin: false }).expect(400);
      expect(off.body.fieldErrors).toEqual({ twoStepLogin: 'Two-step login is required for every staff account' });
      const adminOff = await patch('/security', { twoStepLogin: false }, await signIn(t, 'krishna.v')).expect(400);
      expect(adminOff.body.fieldErrors).toEqual({ twoStepLogin: 'Super admin accounts must use two-step login' });
      await patch('/security', { twoStepLogin: true }).expect(200);
      const empty = await patch('/security', {}).expect(400);
      expect(empty.body.code).toBe('NOTHING_TO_UPDATE');
    });
  });

  describe('Security: no-op saves', () => {
    it('switching sign-in alerts to the value they already have writes nothing', async () => {
      const { body } = await patch('/security', { signInAlerts: true }).expect(200);
      expect(body.signInAlerts.enabled).toBe(true);
      expect(await lastAudit('staff.security_updated')).toBeUndefined();
    });
  });

  describe("Where you're signed in", () => {
    it('lists my live sessions with the device, this one first and marked', async () => {
      await t.request().post('/api/v1/auth/logout').set('Cookie', cashierCookie).expect(204); // start clean
      const phone = await login('meena.k', { ua: CHROME_ANDROID });
      t.clock.advance(5 * 60_000);
      const pc = await login('meena.k', { ua: CHROME_WINDOWS });
      await login('krishna.v'); // someone else's session is never listed
      const ended = await login('meena.k');
      await t.request().post('/api/v1/auth/logout').set('Cookie', ended.cookie).expect(204);

      const { body } = await get('/sessions', pc.cookie).expect(200);
      expect(body.sessions).toHaveLength(2);
      expect(body.sessions[0]).toEqual({
        id: expect.any(String),
        current: true,
        device: { browser: 'Chrome', os: 'Windows', label: 'Windows · Chrome' },
        ip: expect.any(String),
        startedAt: new Date('2026-11-12T12:05:00+05:30').toISOString(),
        lastSeenAt: new Date('2026-11-12T12:05:00+05:30').toISOString(),
      });
      expect(body.sessions[1]).toMatchObject({ current: false, device: { label: 'Android · Chrome' }, startedAt: new Date('2026-11-12T12:00:00+05:30').toISOString() });
      // From the phone, the phone is "this device".
      const fromPhone = await get('/sessions', phone.cookie).expect(200);
      expect(fromPhone.body.sessions[0]).toMatchObject({ current: true, device: { os: 'Android' } });
    });

    it('signs out one other device; that device must sign in again', async () => {
      const phone = await login('meena.k', { ua: CHROME_ANDROID });
      const pc = await login('meena.k', { ua: CHROME_WINDOWS });
      const list = await get('/sessions', pc.cookie).expect(200);
      const phoneSession = list.body.sessions.find((s: { device: { os: string } }) => s.device.os === 'Android');
      await t.request().delete(`${ME}/sessions/${phoneSession.id}`).set('Cookie', pc.cookie).expect(204);
      await t.request().get('/api/v1/auth/me').set('Cookie', phone.cookie).expect(401);
      await t.request().get('/api/v1/auth/me').set('Cookie', pc.cookie).expect(200);
      const a = await lastAudit('auth.session.signed_out');
      expect(a.recordId).toBe(phoneSession.id);
    });

    it("won't end this session (use Log out) or someone else's", async () => {
      const pc = await login('meena.k');
      const mine = (await get('/sessions', pc.cookie).expect(200)).body.sessions[0];
      const self = await t.request().delete(`${ME}/sessions/${mine.id}`).set('Cookie', pc.cookie).expect(409);
      expect(self.body).toMatchObject({ code: 'USE_LOGOUT', message: 'Use Log out to end this session.' });

      const adminLogin = await login('krishna.v');
      const adminSession = (await get('/sessions', adminLogin.cookie).expect(200)).body.sessions[0];
      await t.request().delete(`${ME}/sessions/${adminSession.id}`).set('Cookie', pc.cookie).expect(404);
      await t.request().delete(`${ME}/sessions/not-a-uuid`).set('Cookie', pc.cookie).expect(404);
      await t.request().get('/api/v1/auth/me').set('Cookie', adminLogin.cookie).expect(200);
    });

    it('signs out of all other devices', async () => {
      const phone = await login('meena.k', { ua: CHROME_ANDROID });
      const pc = await login('meena.k', { ua: CHROME_WINDOWS });
      const { body } = await t.request().post(`${ME}/sessions/sign-out-others`).set('Cookie', pc.cookie).expect(200);
      expect(body).toEqual({ signedOut: 2 }); // the phone + the beforeEach session
      await t.request().get('/api/v1/auth/me').set('Cookie', phone.cookie).expect(401);
      await t.request().get('/api/v1/auth/me').set('Cookie', cashierCookie).expect(401);
      const left = await get('/sessions', pc.cookie).expect(200);
      expect(left.body.sessions).toHaveLength(1);
      const a = await lastAudit('auth.session.signed_out_others');
      expect(a.after).toEqual({ signedOut: 2 });
    });

    it('expired sessions are not listed', async () => {
      const old = await login('meena.k', { ua: CHROME_ANDROID });
      t.clock.advance(31 * 60_000); // past the 30-minute inactivity limit
      const pc = await login('meena.k');
      const { body } = await get('/sessions', pc.cookie).expect(200);
      expect(body.sessions).toHaveLength(1);
      void old;
    });
  });

  describe('New-device sign-in alerts (email)', () => {
    beforeEach(async () => {
      await fetch(`${MAILPIT}/messages`, { method: 'DELETE' });
      await t.db.delete(knownDevices);
    });

    it('the first sign-in only remembers the browser; the same browser again sends nothing', async () => {
      const first = await login('meena.k');
      expect(first.deviceSetCookie).toMatch(/^jsk_did=[A-Za-z0-9_-]{22,};/);
      expect(first.deviceSetCookie).toMatch(/HttpOnly/i);
      expect(first.deviceSetCookie).toMatch(/SameSite=Lax/i);
      await login('meena.k', { device: first.device });
      await settle();
      expect(await mailsTo('meena.k@jsk.test', 'New sign-in to your JSK account')).toHaveLength(0);
      const rows = await t.db.select().from(knownDevices).where(eq(knownDevices.subjectId, cashier.id));
      expect(rows).toHaveLength(1);
      expect(rows[0].deviceHash).not.toBe(first.device); // only a hash is stored
    });

    it('a new browser after a known one emails the staff member and is audited', async () => {
      const first = await login('meena.k');
      await login('meena.k', { ua: CHROME_ANDROID });
      const mail = await waitForMail('meena.k@jsk.test', 'New sign-in to your JSK account');
      expect(mail.Text).toContain('Android · Chrome');
      expect(mail.Text).toContain('12 Nov 2026, 12:00 PM');
      expect(mail.Text).toContain("If this wasn't you");
      const a = await lastAudit('auth.login.new_device');
      expect(a.actorId).toBe(cashier.id);
      expect(a.after).toEqual({ device: 'Android · Chrome', alerted: true });
      void first;
    });

    it('no email when the person switched sign-in alerts off (the browser is still remembered)', async () => {
      await login('meena.k');
      await patch('/security', { signInAlerts: false }).expect(200);
      await login('meena.k', { ua: CHROME_ANDROID });
      await settle();
      expect(await mailsTo('meena.k@jsk.test', 'New sign-in to your JSK account')).toHaveLength(0);
      expect(await t.db.select().from(knownDevices).where(and(eq(knownDevices.subjectId, cashier.id), eq(knownDevices.label, 'Android · Chrome')))).toHaveLength(1);
      expect((await lastAudit('auth.login.new_device')).after).toEqual({ device: 'Android · Chrome', alerted: false });
    });

    it('a tampered device cookie is replaced with a fresh one', async () => {
      const r = await login('meena.k', { device: 'bad value!' });
      expect(r.device).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    });
  });

  describe('Notification preferences', () => {
    it('shows the events with my channels (SMS is not available to staff yet)', async () => {
      const { body } = await get('/notification-preferences').expect(200);
      expect(body).toEqual({
        channels: [
          { code: 'inApp', label: 'In-app', available: true },
          { code: 'sms', label: 'SMS', available: false },
          { code: 'email', label: 'Email', available: true },
        ],
        events: [
          { code: 'limit', label: 'Staff limit used up / extra limit request', inApp: true, sms: false, email: true },
          { code: 'approval', label: 'New member or loan waiting for approval', inApp: true, sms: false, email: true },
          { code: 'overdue', label: 'Loan overdue by 30+ days', inApp: true, sms: false, email: true },
          { code: 'withdrawal', label: 'Large withdrawal (over ₹50,000)', inApp: true, sms: false, email: true },
          { code: 'summary', label: 'Daily summary at 7:00 PM', inApp: false, sms: false, email: true },
          { code: 'report', label: 'Scheduled report ready', inApp: true, sms: false, email: true },
        ],
      });
    });

    it('saves my choices without touching anyone else’s', async () => {
      const { body } = await patch('/notification-preferences', { events: [{ code: 'approval', inApp: true, sms: false, email: false }, { code: 'summary', inApp: true, sms: false, email: false }] }).expect(200);
      expect(body.events.find((e: { code: string }) => e.code === 'approval')).toMatchObject({ inApp: true, email: false });
      expect(body.events.find((e: { code: string }) => e.code === 'summary')).toMatchObject({ inApp: true, email: false });
      const again = await get('/notification-preferences').expect(200);
      expect(again.body.events.find((e: { code: string }) => e.code === 'approval').email).toBe(false);
      const other = await get('/notification-preferences', await signIn(t, 'krishna.v')).expect(200);
      expect(other.body.events.find((e: { code: string }) => e.code === 'approval').email).toBe(true);
      expect((await lastAudit('staff.notification_preferences_updated')).after).toEqual({ approval: { email: false }, summary: { inApp: true, email: false } });
    });

    it('saving the defaults again writes nothing', async () => {
      await patch('/notification-preferences', { events: [{ code: 'limit', inApp: true, sms: false, email: true }] }).expect(200);
      expect(await lastAudit('staff.notification_preferences_updated')).toBeUndefined();
    });

    it('the large-withdrawal label follows the society setting', async () => {
      const adminCookie = await signIn(t, 'krishna.v');
      await t.request().patch('/api/v1/settings/society').set('Cookie', adminCookie).send({ security: { inactivityMinutes: 30, withdrawalApprovalAbovePaise: 100_000_00, otpEveryLogin: true } }).expect(200);
      const { body } = await get('/notification-preferences').expect(200);
      expect(body.events.find((e: { code: string }) => e.code === 'withdrawal').label).toBe('Large withdrawal (over ₹1,00,000)');
    });

    it('rejects unknown events, SMS and repeats', async () => {
      const { body } = await patch('/notification-preferences', {
        events: [
          { code: 'birthday', inApp: true, sms: false, email: false },
          { code: 'limit', inApp: true, sms: true, email: false },
          { code: 'overdue', inApp: true, sms: false, email: true },
          { code: 'overdue', inApp: false, sms: false, email: true },
        ],
      }).expect(400);
      expect(body.fieldErrors).toEqual({
        'events.0.code': 'Unknown event',
        'events.1.sms': "SMS to staff isn't set up yet — use email",
        'events.3.code': 'This event is listed twice',
      });
      const empty = await patch('/notification-preferences', { events: [] }).expect(400);
      expect(empty.body.code).toBe('NOTHING_TO_UPDATE');
    });
  });
});
