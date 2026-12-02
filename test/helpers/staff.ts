import { eq } from 'drizzle-orm';
import type { Db } from '../../src/db/db.module';
import type { ReferenceIds } from '../../src/db/seed/reference';
import type { RoleCode } from '../../src/modules/access/permissions';
import { hashPassword } from '../../src/modules/auth/password';
import { staff, staffCredentials } from '../../src/modules/staff/staff.schema';
import type { TestApp } from './app';

export const TEST_PASSWORD = 'Secret@123';
let seq = 100;

export type TestStaff = typeof staff.$inferSelect;

export async function createStaff(
  db: Db,
  ref: ReferenceIds,
  opts: { role: RoleCode; username?: string; branch?: keyof ReferenceIds['branches']; status?: 'active' | 'disabled'; password?: string; counterLabel?: string } ,
): Promise<TestStaff> {
  const n = ++seq;
  const username = opts.username ?? `${opts.role.toLowerCase()}.${n}`;
  const [row] = await db
    .insert(staff)
    .values({
      staffNo: `STF-${String(n).padStart(3, '0')}`,
      username,
      fullName: `Test ${opts.role} ${n}`,
      mobile: `98110${String(n).padStart(5, '0')}`,
      email: `${username}@jsk.test`,
      roleCode: opts.role,
      branchId: ref.branches[opts.branch ?? 'HO'],
      status: opts.status ?? 'active',
      counterLabel: opts.counterLabel ?? null,
    })
    .returning();
  await db.insert(staffCredentials).values({ staffId: row.id, passwordHash: await hashPassword(opts.password ?? TEST_PASSWORD) });
  return row;
}

/** Full sign-in through the API (password → mock OTP 123456). Returns the Cookie header value. */
export async function signIn(t: TestApp, login: string, password = TEST_PASSWORD): Promise<string> {
  const start = await t.request().post('/api/v1/auth/staff/login').send({ login, password }).expect(200);
  const verify = await t.request().post('/api/v1/auth/staff/otp/verify').send({ challengeId: start.body.challengeId, code: '123456' }).expect(200);
  const cookie = ([] as string[]).concat(verify.headers['set-cookie'] ?? []).find((c) => c.startsWith('jsk_sid='));
  if (!cookie) throw new Error('no session cookie');
  return cookie.split(';')[0];
}

export async function disableStaff(db: Db, id: string) {
  await db.update(staff).set({ status: 'disabled' }).where(eq(staff.id, id));
}
