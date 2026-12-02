import { and, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { auditLog } from '../src/modules/audit/audit.schema';
import { staff } from '../src/modules/staff/staff.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { createStaff, signIn, TEST_PASSWORD, type TestStaff } from './helpers/staff';

const CHANGE = '/api/v1/auth/password/change';
const ME = '/api/v1/auth/me';

describe('Change password and allowed login hours', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let cashier: TestStaff;

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30'); // Thursday noon
    ref = await resetDb(t.db);
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
  });

  describe('POST /auth/password/change (Settings → Security)', () => {
    it('validates like the frontend form', async () => {
      const cookie = await signIn(t, 'meena.k');
      const send = (body: object) => t.request().post(CHANGE).set('Cookie', cookie).send(body).expect(400);
      expect((await send({ current: TEST_PASSWORD, next: 'short1', confirm: 'short1' })).body.fieldErrors.next).toBe('At least 8 characters');
      expect((await send({ current: TEST_PASSWORD, next: 'abcdefgh', confirm: 'abcdefgh' })).body.fieldErrors.next).toBe('Include a number');
      expect((await send({ current: TEST_PASSWORD, next: '12345678', confirm: '12345678' })).body.fieldErrors.next).toBe('Include a letter');
      expect((await send({ current: TEST_PASSWORD, next: 'NewPass123', confirm: 'NewPass124' })).body.fieldErrors.confirm).toBe("The passwords don't match");
      expect((await send({ current: TEST_PASSWORD, next: TEST_PASSWORD, confirm: TEST_PASSWORD })).body.fieldErrors.next).toBe('Use a new password');
      expect((await send({ current: 'wrong-one', next: 'NewPass123', confirm: 'NewPass123' })).body.fieldErrors).toEqual({ current: 'Your current password is not right' });
    });

    it('changes it, keeps this session, signs out the others, and audits it', async () => {
      const other = await signIn(t, 'meena.k');
      const mine = await signIn(t, 'meena.k');
      const res = await t.request().post(CHANGE).set('Cookie', mine).send({ current: TEST_PASSWORD, next: 'NewPass123', confirm: 'NewPass123' }).expect(200);
      expect(res.body).toEqual({ changed: true, otherSessionsSignedOut: 1 });
      await t.request().get(ME).set('Cookie', mine).expect(200);
      await t.request().get(ME).set('Cookie', other).expect(401);
      await t.request().post('/api/v1/auth/staff/login').send({ login: 'meena.k', password: TEST_PASSWORD }).expect(401);
      await signIn(t, 'meena.k', 'NewPass123');
      const audits = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'auth.password.changed'), eq(auditLog.actorId, cashier.id)));
      expect(audits).toHaveLength(1);
    });
  });

  describe('allowed login hours (Add staff → Login & access)', () => {
    beforeEach(async () => {
      await t.db.update(staff).set({ loginHours: 'tue_sun_10_19' }).where(eq(staff.id, cashier.id));
    });

    it('refuses sign-in outside the hours, with the allowed window in the message', async () => {
      t.clock.set('2026-11-16T12:00:00+05:30'); // Monday
      const res = await t.request().post('/api/v1/auth/staff/login').send({ login: 'meena.k', password: TEST_PASSWORD }).expect(403);
      expect(res.body).toEqual({ code: 'OUTSIDE_LOGIN_HOURS', message: 'You can sign in 10:00 AM – 7:00 PM · Tue–Sun.' });
      t.clock.set('2026-11-12T09:59:00+05:30');
      await t.request().post('/api/v1/auth/staff/login').send({ login: 'meena.k', password: TEST_PASSWORD }).expect(403);
    });

    it('ends an open session when the window closes', async () => {
      t.clock.set('2026-11-12T18:50:00+05:30');
      const cookie = await signIn(t, 'meena.k');
      await t.request().get(ME).set('Cookie', cookie).expect(200);
      t.clock.set('2026-11-12T19:01:00+05:30');
      const res = await t.request().get(ME).set('Cookie', cookie).expect(401);
      expect(res.body.code).toBe('OUTSIDE_LOGIN_HOURS');
      t.clock.set('2026-11-13T10:30:00+05:30');
      await t.request().get(ME).set('Cookie', cookie).expect(401); // that session is gone for good
    });
  });
});
