import { eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { accounts } from '../src/modules/accounts/accounts.schema';
import { members } from '../src/modules/members/members.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { createStaff, signIn } from './helpers/staff';

/** Members CSV import (DEC-25): the frontend parses the file; the API checks every row and imports all or nothing. */
describe('Members import', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let clerk: string;
  let officer: string;

  const post = (cookie: string, body: object) => t.request().post('/api/v1/members/import').set('Cookie', cookie).send(body);
  const row = (o: Record<string, string>) => ({ 'Full name': 'Mohan Lal', Mobile: '9876500001', 'Joined on': '01/04/2021', ...o });

  beforeAll(async () => {
    t = await createTestApp();
    ref = await resetDb(t.db);
    await createStaff(t.db, ref, { role: 'DATA_ENTRY', username: 'pooja.r' });
    await createStaff(t.db, ref, { role: 'LOAN_OFFICER', username: 'sunita.b' });
    clerk = await signIn(t, 'pooja.r');
    officer = await signIn(t, 'sunita.b');
    const f = factories(t.db, ref);
    await f.member({ name: 'Existing Member', no: '101005' });
  });
  afterAll(() => t.close());

  it('the template has every column and an example row', async () => {
    const r = await t.request().get('/api/v1/members/import/template.csv').set('Cookie', clerk).expect(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    const [head, example] = r.text.trim().split('\n');
    expect(head.split(',')).toEqual(['account_no', 'full_name', 'father_or_husband_name', 'date_of_birth', 'gender', 'mobile', 'email', 'aadhaar', 'pan', 'address', 'city', 'district', 'state', 'pin_code', 'membership_type', 'joined_on', 'branch_code', 'nominee_name', 'nominee_relation', 'compulsory_monthly', 'open_savings']);
    expect(example).toContain('Sunita Devi');
  });

  it('a check run lists every problem by row (row 2 = the first data line) and saves nothing', async () => {
    const { body } = await post(clerk, {
      commit: false,
      rows: [
        row({}),
        row({ Mobile: '123', 'Full name': '' }),
        row({ Aadhaar: '523456789012' }),
        row({ Aadhaar: '5234 5678 9012' }), // the same Aadhaar twice in the file
        row({ 'A/c no': '101005' }), // already used
        row({ 'Branch code': 'ZZ' }),
      ],
    }).expect(200);
    expect(body).toMatchObject({ total: 6, valid: 2 });
    expect(body.errors).toEqual([
      { row: 3, field: 'full_name', message: 'Enter the name' },
      { row: 3, field: 'mobile', message: 'A 10-digit mobile starting with 6–9' },
      { row: 5, field: 'aadhaar', message: 'Same Aadhaar as row 4' },
      { row: 6, field: 'account_no', message: '101005 is already a member' },
      { row: 7, field: 'branch_code', message: 'No branch ZZ' },
    ]);
    expect(body.created).toEqual([]);
    expect(await t.db.$count(members)).toBe(1);
  });

  it('importing with any problem saves nothing (400 with the same list)', async () => {
    const r = await post(clerk, { commit: true, rows: [row({}), row({ Mobile: 'x' })] }).expect(400);
    expect(r.body.code).toBe('IMPORT_INVALID');
    expect(r.body.details.errors).toEqual([{ row: 3, field: 'mobile', message: 'A 10-digit mobile starting with 6–9' }]);
    expect(await t.db.$count(members)).toBe(1);
  });

  it('a clean file imports every member: active, KYC pending, numbered after the last one, CD (and savings) opened', async () => {
    const { body } = await post(clerk, {
      commit: true,
      rows: [
        row({ 'Full name': 'Sunita Devi', Aadhaar: '623456789012', 'Nominee name': 'Ram Prakash', 'Nominee relation': 'Husband', 'Open savings': 'yes', 'Compulsory monthly': '500' }),
        row({ 'Full name': 'Kept Number', 'A/c no': '102500' }),
        row({ 'Full name': 'Third Member' }),
      ],
    }).expect(200);
    expect(body).toMatchObject({ total: 3, valid: 3, errors: [] });
    expect(body.created).toEqual([
      { row: 2, memberNo: '101006', fullName: 'Sunita Devi' },
      { row: 3, memberNo: '102500', fullName: 'Kept Number' },
      { row: 4, memberNo: '101007', fullName: 'Third Member' },
    ]);
    const [m] = await t.db.select().from(members).where(eq(members.memberNo, '101006'));
    expect(m).toMatchObject({ status: 'active', kycStatus: 'pending', joinedOn: '2021-04-01', aadhaarLast4: '9012', compulsoryMonthlyPaise: 500_00 });
    const accts = await t.db.select({ product: accounts.product, balance: accounts.balancePaise }).from(accounts).where(eq(accounts.memberId, m.id));
    expect(accts.map((a) => a.product).sort()).toEqual(['CD', 'SB']);
    expect(accts.every((a) => a.balance === 0)).toBe(true);
    const profile = (await t.request().get('/api/v1/members/101006').set('Cookie', clerk).expect(200)).body;
    expect(profile.nominees).toEqual([expect.objectContaining({ name: 'Ram Prakash', relation: 'spouse' })]);
    // Importing the same Aadhaar again is refused.
    const again = await post(clerk, { commit: false, rows: [row({ Aadhaar: '623456789012' })] }).expect(200);
    expect(again.body.errors).toEqual([{ row: 2, field: 'aadhaar', message: 'This Aadhaar is already registered (101006)' }]);
  });

  it('needs members.create; at most 500 rows; an empty file is refused', async () => {
    await post(officer, { commit: false, rows: [row({})] }).expect(403);
    await post(clerk, { commit: false, rows: Array.from({ length: 501 }, () => row({})) }).expect(400);
    await post(clerk, { commit: false, rows: [] }).expect(400);
  });
});
