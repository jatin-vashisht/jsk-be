import { and, eq } from 'drizzle-orm';
import { auditLog } from '../src/modules/audit/audit.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { createStaff, disableStaff, signIn, TEST_PASSWORD, type TestStaff } from './helpers/staff';
import type { ReferenceIds } from '../src/db/seed/reference';

const LOGIN = '/api/v1/auth/staff/login';
const VERIFY = '/api/v1/auth/staff/otp/verify';
const RESEND = '/api/v1/auth/otp/resend';
const ME = '/api/v1/auth/me';
const LOGOUT = '/api/v1/auth/logout';
const MIN = 60_000;

describe('Staff sign-in (password + OTP) and sessions', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: TestStaff;
  let cashier: TestStaff;

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T10:00:00+05:30');
    ref = await resetDb(t.db);
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k', counterLabel: 'Counter 1' });
  });

  const login = (body: object) => t.request().post(LOGIN).send(body);
  const start = async (l = 'krishna.v') => (await login({ login: l, password: TEST_PASSWORD }).expect(200)).body;

  describe('step 1: password', () => {
    it('accepts the username and starts an email OTP challenge (no session yet)', async () => {
      const res = await login({ login: 'krishna.v', password: TEST_PASSWORD }).expect(200);
      expect(res.body).toEqual({
        challengeId: expect.any(String),
        channel: 'email',
        channels: ['email'],
        destinations: { email: 'k•••@jsk.test' },
        destinationMasked: 'k•••@jsk.test',
        expiresInSeconds: 300,
        resendAfterSeconds: 30,
      });
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('also accepts the staff ID, in any letter case (login identifier D13 still open)', async () => {
      await login({ login: admin.staffNo.toLowerCase(), password: TEST_PASSWORD }).expect(200);
      await login({ login: 'KRISHNA.V', password: TEST_PASSWORD }).expect(200);
    });

    it('gives the same answer for a wrong password and an unknown user', async () => {
      const wrong = await login({ login: 'krishna.v', password: 'nope' }).expect(401);
      const unknown = await login({ login: 'nobody', password: 'nope' }).expect(401);
      expect(wrong.body).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Staff ID/username or password is incorrect.' });
      expect(unknown.body).toEqual(wrong.body);
    });

    it('validates the body', async () => {
      const res = await login({}).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(res.body.fieldErrors)).toEqual(expect.arrayContaining(['login', 'password']));
    });

    it('locks the account for 15 minutes after 5 wrong passwords', async () => {
      for (let i = 0; i < 5; i++) await login({ login: 'krishna.v', password: 'wrong' }).expect(401);
      const locked = await login({ login: 'krishna.v', password: TEST_PASSWORD }).expect(423);
      expect(locked.body).toMatchObject({ code: 'ACCOUNT_LOCKED', details: { retryAfterMinutes: 15 } });
      t.clock.advance(15 * MIN + 1000);
      await login({ login: 'krishna.v', password: TEST_PASSWORD }).expect(200);
    });

    it('resets the failure count after a correct password', async () => {
      for (let i = 0; i < 4; i++) await login({ login: 'krishna.v', password: 'wrong' }).expect(401);
      await login({ login: 'krishna.v', password: TEST_PASSWORD }).expect(200);
      for (let i = 0; i < 4; i++) await login({ login: 'krishna.v', password: 'wrong' }).expect(401);
      await login({ login: 'krishna.v', password: TEST_PASSWORD }).expect(200);
    });

    it('refuses disabled staff', async () => {
      await disableStaff(t.db, cashier.id);
      const res = await login({ login: 'meena.k', password: TEST_PASSWORD }).expect(403);
      expect(res.body.code).toBe('ACCOUNT_DISABLED');
    });
  });

  describe('step 2: OTP', () => {
    it('signs in with the mock OTP 123456 and sets an HttpOnly session cookie', async () => {
      const { challengeId } = await start();
      const res = await t.request().post(VERIFY).send({ challengeId, code: '123456' }).expect(200);
      const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('jsk_sid='))!;
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(cookie).toMatch(/Path=\//);
      expect(res.body.user).toMatchObject({ username: 'krishna.v', staffNo: admin.staffNo, role: { code: 'SUPER_ADMIN', name: 'Super Admin' }, branch: { name: 'Head Office, Badli' } });
      expect(res.body.permissions).toEqual(expect.arrayContaining(['dashboard.society', 'superadmin', 'members.approve']));
    });

    it('rejects a wrong code and counts the attempts left', async () => {
      const { challengeId } = await start();
      const res = await t.request().post(VERIFY).send({ challengeId, code: '000000' }).expect(401);
      expect(res.body).toMatchObject({ code: 'OTP_INVALID', details: { attemptsLeft: 4 } });
    });

    it('burns the challenge after 5 wrong codes, even if the 6th is right', async () => {
      const { challengeId } = await start();
      for (let i = 0; i < 4; i++) await t.request().post(VERIFY).send({ challengeId, code: '000000' }).expect(401);
      await t.request().post(VERIFY).send({ challengeId, code: '000000' }).expect(429);
      const res = await t.request().post(VERIFY).send({ challengeId, code: '123456' }).expect(429);
      expect(res.body.code).toBe('OTP_TOO_MANY_ATTEMPTS');
    });

    it('expires after 5 minutes', async () => {
      const { challengeId } = await start();
      t.clock.advance(5 * MIN + 1000);
      const res = await t.request().post(VERIFY).send({ challengeId, code: '123456' }).expect(401);
      expect(res.body.code).toBe('OTP_EXPIRED');
    });

    it('refuses the OTP if the account was disabled after the password step', async () => {
      const { challengeId } = await start('meena.k');
      await disableStaff(t.db, cashier.id);
      const res = await t.request().post(VERIFY).send({ challengeId, code: '123456' }).expect(403);
      expect(res.body.code).toBe('ACCOUNT_DISABLED');
    });

    it('cannot be used twice', async () => {
      const { challengeId } = await start();
      await t.request().post(VERIFY).send({ challengeId, code: '123456' }).expect(200);
      const res = await t.request().post(VERIFY).send({ challengeId, code: '123456' }).expect(401);
      expect(res.body.code).toBe('OTP_ALREADY_USED');
    });

    it('rejects an unknown challenge id and a malformed code', async () => {
      await t.request().post(VERIFY).send({ challengeId: '018f0000-0000-7000-8000-000000000000', code: '123456' }).expect(401);
      const bad = await t.request().post(VERIFY).send({ challengeId: 'x', code: '12' }).expect(400);
      expect(Object.keys(bad.body.fieldErrors)).toEqual(expect.arrayContaining(['challengeId', 'code']));
    });

    it('resend: waits 30 s between sends and allows at most 3 resends', async () => {
      const { challengeId } = await start();
      const early = await t.request().post(RESEND).send({ challengeId }).expect(429);
      expect(early.body).toMatchObject({ code: 'OTP_RESEND_TOO_SOON', details: { retryAfterSeconds: 30 } });
      for (let i = 0; i < 3; i++) {
        t.clock.advance(31_000);
        await t.request().post(RESEND).send({ challengeId }).expect(200);
      }
      t.clock.advance(31_000);
      const limit = await t.request().post(RESEND).send({ challengeId }).expect(429);
      expect(limit.body.code).toBe('OTP_RESEND_LIMIT');
      await t.request().post(VERIFY).send({ challengeId, code: '123456' }).expect(200);
    });
  });

  describe('session', () => {
    it('GET /auth/me returns the signed-in staff member, role and permissions', async () => {
      const cookie = await signIn(t, 'meena.k');
      const res = await t.request().get(ME).set('Cookie', cookie).expect(200);
      expect(res.body.user).toMatchObject({ username: 'meena.k', fullName: cashier.fullName, role: { code: 'CASHIER' }, counterLabel: 'Counter 1' });
      expect(res.body.permissions).toContain('cash.post');
      expect(res.body.permissions).not.toContain('dashboard.society');
    });

    it('requires a session for protected routes', async () => {
      const res = await t.request().get(ME).expect(401);
      expect(res.body.code).toBe('UNAUTHENTICATED');
      await t.request().get(ME).set('Cookie', 'jsk_sid=forged-token').expect(401);
    });

    it('signs out after 30 minutes of inactivity; activity keeps it alive', async () => {
      const cookie = await signIn(t, 'krishna.v');
      t.clock.advance(20 * MIN);
      await t.request().get(ME).set('Cookie', cookie).expect(200);
      t.clock.advance(20 * MIN);
      await t.request().get(ME).set('Cookie', cookie).expect(200);
      t.clock.advance(31 * MIN);
      await t.request().get(ME).set('Cookie', cookie).expect(401);
    });

    it('never lasts longer than 12 hours, even when active', async () => {
      const cookie = await signIn(t, 'krishna.v');
      for (let h = 0; h < 12 * 4; h++) {
        t.clock.advance(15 * MIN);
        if (h < 47) await t.request().get(ME).set('Cookie', cookie).expect(200);
      }
      await t.request().get(ME).set('Cookie', cookie).expect(401);
    });

    it('ends immediately when the staff member is disabled', async () => {
      const cookie = await signIn(t, 'meena.k');
      await disableStaff(t.db, cashier.id);
      await t.request().get(ME).set('Cookie', cookie).expect(401);
    });

    it('logout revokes the session and clears the cookie', async () => {
      const cookie = await signIn(t, 'krishna.v');
      const res = await t.request().post(LOGOUT).set('Cookie', cookie).expect(204);
      expect(String(res.headers['set-cookie'])).toMatch(/jsk_sid=;/);
      await t.request().get(ME).set('Cookie', cookie).expect(401);
    });
  });

  describe('audit trail', () => {
    it('records failed and successful sign-ins and sign-outs', async () => {
      await login({ login: 'krishna.v', password: 'wrong' }).expect(401);
      const cookie = await signIn(t, 'krishna.v');
      await t.request().post(LOGOUT).set('Cookie', cookie).expect(204);

      const rows = await t.db.select().from(auditLog).where(and(eq(auditLog.module, 'auth'), eq(auditLog.actorId, admin.id))).orderBy(auditLog.at);
      // The first sign-in also remembers the browser (no alert: there's no earlier device to compare with).
      expect(rows.map((r) => r.action)).toEqual(['auth.login.failed', 'auth.login.password_ok', 'auth.login.succeeded', 'auth.login.new_device', 'auth.logout']);
      expect(rows.find((r) => r.action === 'auth.login.new_device')!.after).toMatchObject({ alerted: false });
      const ok = rows.find((r) => r.action === 'auth.login.succeeded')!;
      expect(ok.otpVerified).toBe(true);
      expect(ok.actorRole).toBe('SUPER_ADMIN');
    });
  });
});
