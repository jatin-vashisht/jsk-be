import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { createStaff, TEST_PASSWORD } from './helpers/staff';

/**
 * Proves the "change .env only" promise: with OTP_PROVIDER=email the same code path emails a
 * random code over SMTP. Locally SMTP is Mailpit (docker-compose); in production it's Brevo.
 */
const MAILPIT = `http://localhost:${process.env.MAILPIT_UI_PORT ?? 8025}/api/v1`;

async function latestMailTo(address: string) {
  for (let i = 0; i < 20; i++) {
    const list = (await (await fetch(`${MAILPIT}/messages`)).json()) as { messages: { ID: string; Subject: string; To: { Address: string }[] }[] };
    const hit = list.messages.find((m) => m.To.some((t) => t.Address === address));
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no email to ${address}`);
}

describe('OTP_PROVIDER=email (Mailpit locally, Brevo in production)', () => {
  let t: TestApp;
  const saved = { ...process.env };

  beforeAll(async () => {
    Object.assign(process.env, { OTP_PROVIDER: 'email', SMTP_HOST: 'localhost', SMTP_PORT: process.env.MAILPIT_SMTP_PORT ?? '1025' });
    t = await createTestApp();
    const ref = await resetDb(t.db);
    await createStaff(t.db, ref, { role: 'CASHIER', username: 'mail.test' });
    await fetch(`${MAILPIT}/messages`, { method: 'DELETE' });
  });
  afterAll(async () => {
    await t.close();
    process.env = saved;
  });

  it('emails a random 6-digit code that signs the staff member in', async () => {
    const start = await t.request().post('/api/v1/auth/staff/login').send({ login: 'mail.test', password: TEST_PASSWORD }).expect(200);
    expect(start.body.channel).toBe('email');

    const mail = await latestMailTo('mail.test@jsk.test');
    const code = /(\d{6})/.exec(mail.Subject)?.[1];
    expect(code).toMatch(/^\d{6}$/);

    if (code !== '123456') {
      await t.request().post('/api/v1/auth/staff/otp/verify').send({ challengeId: start.body.challengeId, code: '123456' }).expect(401);
    }
    await t.request().post('/api/v1/auth/staff/otp/verify').send({ challengeId: start.body.challengeId, code }).expect(200);
  });
});
