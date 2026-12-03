import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { createStaff, signIn } from './helpers/staff';

/** Behind Caddy (TRUST_PROXY_HOPS=1) the real client IP comes from X-Forwarded-For; without it the header is ignored. */
async function sessionIp(hops: string, forwardedFor: string) {
  const saved = { ...process.env };
  process.env.TRUST_PROXY_HOPS = hops;
  let t: TestApp | undefined;
  try {
    t = await createTestApp();
    const ref = await resetDb(t.db);
    await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    await signIn(t, 'meena.k');
    const start = await t.request().post('/api/v1/auth/staff/login').set('X-Forwarded-For', forwardedFor).send({ login: 'meena.k', password: 'Secret@123' }).expect(200);
    const verify = await t.request().post('/api/v1/auth/staff/otp/verify').set('X-Forwarded-For', forwardedFor).send({ challengeId: start.body.challengeId, code: '123456' }).expect(200);
    const cookie = ([] as string[]).concat(verify.headers['set-cookie']).find((c) => c.startsWith('jsk_sid='))!.split(';')[0];
    const { body } = await t.request().get('/api/v1/me/sessions').set('Cookie', cookie).set('X-Forwarded-For', forwardedFor).expect(200);
    return body.sessions[0].ip as string;
  } finally {
    await t?.close();
    process.env = saved;
  }
}

describe('Client IP behind a proxy', () => {
  it('uses X-Forwarded-For when one proxy hop is trusted', async () => {
    expect(await sessionIp('1', '49.36.1.2')).toBe('49.36.1.2');
  });
  it('ignores X-Forwarded-For by default (it could be forged)', async () => {
    expect(await sessionIp('0', '49.36.1.2')).not.toBe('49.36.1.2');
  });
});
