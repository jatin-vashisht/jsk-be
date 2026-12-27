import { eq } from 'drizzle-orm';
import { SmsSender, type SmsMessage } from '../src/infra/sms/sms';
import { otpChallenges } from '../src/modules/auth/auth.schema';
import { staff } from '../src/modules/staff/staff.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { createStaff, TEST_PASSWORD } from './helpers/staff';

/**
 * Sign-in and approval codes go by SMS (AWS End User Messaging) and by email together; email is the fallback when
 * the SMS fails or the person has no mobile. SMS_ONLY_TO keeps test deployments from texting made-up numbers.
 */
class FakeSms extends SmsSender {
  readonly enabled = true;
  readonly sent: SmsMessage[] = [];
  fail = false;
  async send(m: SmsMessage) {
    if (this.fail) throw new Error('carrier refused');
    this.sent.push(m);
  }
}

describe('Codes by SMS and email', () => {
  let t: TestApp;
  const sms = new FakeSms();
  const saved = { ...process.env };
  let cashier: Awaited<ReturnType<typeof createStaff>>;
  let admin: Awaited<ReturnType<typeof createStaff>>;

  const login = (username: string) => t.request().post('/api/v1/auth/staff/login').send({ login: username, password: TEST_PASSWORD }).expect(200);

  beforeAll(async () => {
    process.env.SMS_ONLY_TO = '';
    t = await createTestApp({ overrides: [{ provide: SmsSender, useValue: sms }] });
    const ref = await resetDb(t.db);
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'sms.cashier' });
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'sms.admin' });
  });
  afterAll(async () => {
    await t.close();
    process.env = saved;
  });
  beforeEach(() => {
    sms.sent.length = 0;
    sms.fail = false;
  });

  it('a sign-in code goes to the mobile and the email; both are named on the screen', async () => {
    const { body } = await login('sms.cashier');
    expect(body.channels).toEqual(['sms', 'email']);
    expect(body.destinations).toEqual({ sms: `+91 ${cashier.mobile.slice(0, 2)}XXX XX${cashier.mobile.slice(-3)}`, email: 's•••@jsk.test' });
    expect(body.destinationMasked).toBe(`${body.destinations.sms} and ${body.destinations.email}`);
    expect(sms.sent).toEqual([{ to: cashier.mobile, template: 'otp', text: '123456 is your Jai Shri Vishnu Society sign-in code. It expires in 5 minutes. Do not share it with anyone.' }]);
    await t.request().post('/api/v1/auth/staff/otp/verify').send({ challengeId: body.challengeId, code: '123456' }).expect(200);
  });

  it('if the SMS fails, the email still carries the code (fallback) and the screen says email', async () => {
    sms.fail = true;
    const { body } = await login('sms.cashier');
    expect(body.channels).toEqual(['email']);
    expect(body.destinationMasked).toBe('s•••@jsk.test');
  });

  it('resending sends the SMS again', async () => {
    const { body } = await login('sms.cashier');
    await t.db.update(otpChallenges).set({ lastSentAt: new Date('2020-01-01T00:00:00Z') }) // the test app runs on a fixed clock.where(eq(otpChallenges.id, body.challengeId));
    const r = await t.request().post('/api/v1/auth/otp/resend').send({ challengeId: body.challengeId });
    expect(r.body).toMatchObject({ challengeId: body.challengeId });
    expect(sms.sent).toHaveLength(2);
  });

  it('no mobile on record → email only', async () => {
    await t.db.update(staff).set({ mobile: '' }).where(eq(staff.id, cashier.id));
    const { body } = await login('sms.cashier');
    expect(body.channels).toEqual(['email']);
    expect(sms.sent).toHaveLength(0);
    await t.db.update(staff).set({ mobile: cashier.mobile }).where(eq(staff.id, cashier.id));
  });

  it('SMS_ONLY_TO: numbers not on the list get the email only', async () => {
    process.env.SMS_ONLY_TO = '9000000001';
    const other = await createTestApp({ overrides: [{ provide: SmsSender, useValue: sms }] });
    try {
      const { body } = await other.request().post('/api/v1/auth/staff/login').send({ login: 'sms.cashier', password: TEST_PASSWORD }).expect(200);
      expect(body.channels).toEqual(['email']);
      expect(sms.sent).toHaveLength(0);
    } finally {
      await other.close();
      process.env.SMS_ONLY_TO = '';
    }
  });

  it('approval codes go to the approver by SMS and email too', async () => {
    const start = await login('sms.admin');
    const cookie = (await t.request().post('/api/v1/auth/staff/otp/verify').send({ challengeId: start.body.challengeId, code: '123456' }).expect(200)).headers['set-cookie'];
    sms.sent.length = 0;
    const c = await t.request().post('/api/v1/approvals/challenges').set('Cookie', cookie).send({ action: 'limits.topup', recordId: `${cashier.staffNo}=500000` }).expect(201);
    expect(c.body.channels).toEqual(['sms', 'email']);
    expect(sms.sent[0]).toMatchObject({ to: admin.mobile, template: 'otp' });
    expect(sms.sent[0].text).toMatch(/^123456 is your Jai Shri Vishnu Society approval code\./);
  });
});
