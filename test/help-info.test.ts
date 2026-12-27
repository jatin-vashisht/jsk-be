import { societySettings } from '../src/modules/settings/settings.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { createStaff, signIn } from './helpers/staff';

/** Help page: the office contact (Settings → Society) and live system status, for every signed-in staff member. */
describe('GET /help/info', () => {
  let t: TestApp;
  let cookie: string;

  beforeAll(async () => {
    t = await createTestApp();
    const ref = await resetDb(t.db);
    await createStaff(t.db, ref, { role: 'DATA_ENTRY', username: 'help.reader' });
    cookie = await signIn(t, 'help.reader');
  });
  afterAll(() => t.close());

  it('needs a session', async () => {
    await t.request().get('/api/v1/help/info').expect(401);
  });

  it('any role sees the office contact from the society settings, and the live status', async () => {
    await t.db.update(societySettings).set({ officePhone: '011 2345 6789', officeEmail: 'office@jsv.example', address: 'Badli, Delhi – 110042' });
    const { body } = await t.request().get('/api/v1/help/info').set('Cookie', cookie).expect(200);
    expect(body.office).toEqual({ name: expect.any(String), phone: '011 2345 6789', email: 'office@jsv.example', address: 'Badli, Delhi – 110042' });
    expect(body.status).toEqual({ database: true, jobs: true, sms: false, version: expect.stringMatching(/^\d+\.\d+\.\d+/) });
  });

  it('empty contact fields come back as null (the page asks the super admin to fill them)', async () => {
    await t.db.update(societySettings).set({ officePhone: null, officeEmail: '', address: null });
    const { body } = await t.request().get('/api/v1/help/info').set('Cookie', cookie).expect(200);
    expect(body.office).toMatchObject({ phone: null, email: null, address: null });
  });
});
