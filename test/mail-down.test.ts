import { desc, eq } from 'drizzle-orm';
import { Mailer } from '../src/infra/mail/mailer';
import { auditLog } from '../src/modules/audit/audit.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { createStaff, signIn, TEST_PASSWORD } from './helpers/staff';

/** Email is a side effect: when the mail server is down, sign-ins and saves still succeed. */
describe('When the mail server is down', () => {
  let t: TestApp;
  const attempts: string[] = [];
  const brokenMailer = {
    send: async (m: { subject: string }) => {
      attempts.push(m.subject);
      throw new Error('connect ECONNREFUSED 127.0.0.1:1025');
    },
  };

  beforeAll(async () => (t = await createTestApp({ overrides: [{ provide: Mailer, useValue: brokenMailer }] })));
  afterAll(() => t.close());
  beforeEach(async () => {
    attempts.length = 0;
    const ref = await resetDb(t.db);
    await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
  });

  it('a sign-in from a new device still succeeds (the alert just fails)', async () => {
    await signIn(t, 'meena.k'); // first browser: remembered, no alert
    const start = await t.request().post('/api/v1/auth/staff/login').set('User-Agent', 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0.0.0 Mobile Safari/537.36').send({ login: 'meena.k', password: TEST_PASSWORD }).expect(200);
    await t.request().post('/api/v1/auth/staff/otp/verify').set('User-Agent', 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0.0.0 Mobile Safari/537.36').send({ challengeId: start.body.challengeId, code: '123456' }).expect(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(attempts).toEqual(['New sign-in to your JSK account']);
    const [a] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'auth.login.new_device')).orderBy(desc(auditLog.at)).limit(1);
    expect(a.after).toMatchObject({ alerted: true });
  });

  it('changing my email still saves (the notice to the old address just fails)', async () => {
    const cookie = await signIn(t, 'meena.k');
    const { body } = await t.request().patch('/api/v1/me/profile').set('Cookie', cookie).send({ email: 'meena.new@jsk.test' }).expect(200);
    expect(body.email).toBe('meena.new@jsk.test');
    await new Promise((r) => setTimeout(r, 50));
    expect(attempts).toEqual(['Your JSK sign-in email was changed']);
  });
});
