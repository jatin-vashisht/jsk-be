import { desc, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { auditLog } from '../src/modules/audit/audit.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Settings → Branches (backend plan M5; the frontend links to it but has no screen yet, gap G14). */
const URL = '/api/v1/settings/branches';

describe('Branches', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: TestStaff;
  let adminCookie: string;

  const post = (body: unknown, cookie = adminCookie) => t.request().post(URL).set('Cookie', cookie).send(body as object);
  const patch = (id: string, body: unknown, cookie = adminCookie) => t.request().patch(`${URL}/${id}`).set('Cookie', cookie).send(body as object);
  const lastAudit = async (action: string) => (await t.db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(desc(auditLog.at)).limit(1))[0];

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    await createStaff(t.db, ref, { role: 'CASHIER', branch: 'BADLI' });
    await createStaff(t.db, ref, { role: 'CASHIER', branch: 'BADLI', status: 'disabled' });
    await createStaff(t.db, ref, { role: 'RECOVERY_AGENT', branch: 'FN' });
    adminCookie = await signIn(t, 'krishna.v');
  });

  it('lists branches in display order with how many staff each has', async () => {
    const { body } = await t.request().get(URL).set('Cookie', adminCookie).expect(200);
    expect(body.branches.map((b: { code: string; staffCount: number; active: boolean }) => [b.code, b.staffCount, b.active])).toEqual([
      ['HO', 1, true],
      ['BADLI', 2, true],
      ['FN', 1, true],
      ['FS', 0, true],
    ]);
    expect(body.branches[0]).toEqual({ id: ref.branches.HO, code: 'HO', name: 'Head Office, Badli', kind: 'office', address: null, active: true, staffCount: 1 });
  });

  it('is super admin only', async () => {
    await t.request().get(URL).expect(401);
    const bm = await createStaff(t.db, ref, { role: 'BRANCH_MANAGER' });
    const cookie = await signIn(t, bm.username);
    await t.request().get(URL).set('Cookie', cookie).expect(403);
    await post({ code: 'ROH', name: 'Rohini Branch', kind: 'office' }, cookie).expect(403);
    await patch(ref.branches.FS, { name: 'X' }, cookie).expect(403);
  });

  it('adds a branch (code upper-cased, placed last), which then shows on Add staff', async () => {
    const { body } = await post({ code: 'roh', name: 'Rohini Branch', kind: 'office', address: 'Sector 7, Rohini, Delhi – 110085' }).expect(201);
    expect(body).toMatchObject({ code: 'ROH', name: 'Rohini Branch', kind: 'office', address: 'Sector 7, Rohini, Delhi – 110085', active: true, staffCount: 0 });
    const list = await t.request().get(URL).set('Cookie', adminCookie).expect(200);
    expect(list.body.branches.at(-1).code).toBe('ROH');
    const opts = await t.request().get('/api/v1/staff/form-options').set('Cookie', adminCookie).expect(200);
    expect(opts.body.branches.map((b: { code: string }) => b.code)).toContain('ROH');
    const a = await lastAudit('settings.branch.created');
    expect(a.recordId).toBe('ROH');
    expect(a.after).toMatchObject({ code: 'ROH', name: 'Rohini Branch' });
  });

  it('rejects bad or taken codes and names', async () => {
    const bad = await post({ code: 'R', name: 'ab', kind: 'shop' }).expect(400);
    expect(bad.body.fieldErrors).toEqual({
      code: '2–10 letters or digits',
      name: 'Enter the branch name',
      kind: 'Pick office or field zone',
    });
    const taken = await post({ code: 'badli', name: 'Another Badli', kind: 'office' }).expect(409);
    expect(taken.body.fieldErrors).toEqual({ code: 'This code is already used' });
    const sameName = await post({ code: 'BAD2', name: '  badli branch ', kind: 'office' }).expect(409);
    expect(sameName.body.fieldErrors).toEqual({ name: 'A branch with this name already exists' });
  });

  it('renames a branch and changes its kind and address; the code never changes', async () => {
    const { body } = await patch(ref.branches.FS, { name: 'Field · South-West zone', address: 'Najafgarh', code: 'XX' }).expect(200);
    expect(body).toMatchObject({ id: ref.branches.FS, code: 'FS', name: 'Field · South-West zone', kind: 'field_zone', address: 'Najafgarh' });
    const a = await lastAudit('settings.branch.updated');
    expect(a.before).toEqual({ name: 'Field · South zone', address: null });
    expect(a.after).toEqual({ name: 'Field · South-West zone', address: 'Najafgarh' });
    const dup = await patch(ref.branches.FS, { name: 'Badli Branch' }).expect(409);
    expect(dup.body.fieldErrors).toEqual({ name: 'A branch with this name already exists' });
  });

  it('closes a branch only when nobody works there; closed branches disappear from Add staff', async () => {
    const busy = await patch(ref.branches.BADLI, { active: false }).expect(409);
    expect(busy.body).toMatchObject({ code: 'BRANCH_HAS_STAFF', message: 'Move the 2 staff members at Badli Branch to another branch first.', details: { staffCount: 2 } });
    const one = await patch(ref.branches.FN, { active: false }).expect(409);
    expect(one.body.message).toBe('Move the 1 staff member at Field · North zone to another branch first.');

    await patch(ref.branches.FS, { active: false }).expect(200);
    const opts = await t.request().get('/api/v1/staff/form-options').set('Cookie', adminCookie).expect(200);
    expect(opts.body.branches.map((b: { code: string }) => b.code)).not.toContain('FS');
    const newStaff = {
      fullName: 'Rohit Mehra', fatherName: 'Sushil Mehra', dateOfBirth: '1992-03-12', gender: 'male', mobile: '9873321450',
      email: 'rohit.mehra@jsk.test', aadhaar: '345678901234', address: 'H.No. 5, Rohini, Delhi – 110085', role: 'CASHIER',
      branchId: ref.branches.FS, reportsToStaffId: admin.id, joiningDate: '2026-11-15', employmentType: 'probation',
      username: 'rohit.m', loginHours: 'tue_sun_10_19', dailyLimitPaise: 100_000_00, maxSinglePaise: 50_000_00,
    };
    const create = await t.request().post('/api/v1/staff').set('Cookie', adminCookie).send(newStaff).expect(400);
    expect(create.body.fieldErrors).toEqual({ branchId: 'Select the branch' });

    const reopened = await patch(ref.branches.FS, { active: true }).expect(200);
    expect(reopened.body.active).toBe(true);
  });

  it('a branch can be added without an address; saving the same values writes no audit entry', async () => {
    const { body } = await post({ code: 'FW', name: 'Field · West zone', kind: 'field_zone', address: null }).expect(201);
    expect(body.address).toBeNull();
    await patch(body.id, { name: 'Field · West zone', kind: 'field_zone' }).expect(200);
    expect(await lastAudit('settings.branch.updated')).toBeUndefined();
  });

  it('404 for an unknown branch, 400 for an empty change', async () => {
    await patch('00000000-0000-7000-8000-000000000000', { name: 'Nowhere' }).expect(404);
    await patch('not-a-uuid', { name: 'Nowhere' }).expect(404);
    const empty = await patch(ref.branches.FS, {}).expect(400);
    expect(empty.body.code).toBe('NOTHING_TO_UPDATE');
  });
});
