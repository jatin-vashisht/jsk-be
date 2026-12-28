import { eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { members } from '../src/modules/members/members.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { createStaff, signIn } from './helpers/staff';

/**
 * Member portal (DEC-27): a member signs in with their account number and mobile, gets a code by SMS and email, and
 * sees their own accounts, passbooks and loans (read-only). Member and staff sessions are separate cookies.
 */
describe('Member portal', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let me: Awaited<ReturnType<ReturnType<typeof factories>['member']>>;
  let otherAccountNo: string;
  let otherLoanNo: string;
  let myLoanNo: string;
  let staffCookie: string;

  const memberCookieOf = (res: { headers: Record<string, unknown> }) => ((res.headers['set-cookie'] as string[]) ?? []).find((c) => c.startsWith('jsk_msid='))?.split(';')[0] ?? '';

  async function signInMember(accountNo: string, mobile: string) {
    const start = await t.request().post('/api/v1/auth/member/login').send({ accountNo, mobile }).expect(200);
    const done = await t.request().post('/api/v1/auth/member/otp/verify').send({ challengeId: start.body.challengeId, code: '123456' }).expect(200);
    return { start: start.body, cookie: memberCookieOf(done), body: done.body };
  }

  beforeAll(async () => {
    t = await createTestApp();
    ref = await resetDb(t.db);
    const f = factories(t.db, ref);
    me = await f.member({ name: 'Sunita Devi', no: '101201' });
    await t.db.update(members).set({ email: 'sunita@example.com' }).where(eq(members.id, me.id));
    const sb = await f.account(me.id, { product: 'SB', balance: 12_500, no: 'SB-1201' });
    await f.txn({ type: 'deposit', mode: 'cash', amount: 2_500, at: '2026-11-05T11:00:00+05:30', memberId: me.id, accountId: sb.id });
    myLoanNo = (await f.loan(me.id, { principal: 50_000, months: 12, issuedOn: '2026-06-01', firstDue: '2026-07-05', paidCount: 4 })).loan.loanNo;
    const other = await f.member({ name: 'Other Person', no: '101202' });
    otherAccountNo = (await f.account(other.id, { product: 'SB', balance: 9_000, no: 'SB-1202' })).accountNo;
    otherLoanNo = (await f.loan(other.id, { principal: 20_000 })).loan.loanNo;
    await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    staffCookie = await signIn(t, 'meena.k');
  });
  afterAll(() => t.close());

  it('wrong mobile, unknown account or a closed membership: the same refusal', async () => {
    for (const body of [{ accountNo: '101201', mobile: '9000000000' }, { accountNo: '109999', mobile: me.mobile }]) {
      const r = await t.request().post('/api/v1/auth/member/login').send(body).expect(401);
      expect(r.body.code).toBe('MEMBER_LOGIN_FAILED');
    }
  });

  it('signs in with account number + mobile and a code; the session is a separate cookie', async () => {
    const { start, cookie, body } = await signInMember('101201', me.mobile);
    expect(start.channels).toContain('email');
    expect(start.destinationMasked).toContain('s•••@example.com');
    expect(cookie).toMatch(/^jsk_msid=/);
    expect(body).toMatchObject({ member: { memberNo: '101201', fullName: 'Sunita Devi' } });
  });

  it('shows only the member’s own accounts, passbook and loans', async () => {
    const { cookie } = await signInMember('101201', me.mobile);
    const get = (p: string) => t.request().get(`/api/v1/member${p}`).set('Cookie', cookie);
    const profile = (await get('/me').expect(200)).body;
    expect(profile).toMatchObject({ memberNo: '101201', fullName: 'Sunita Devi', status: 'active' });
    const accts = (await get('/accounts').expect(200)).body;
    expect(accts).toEqual([expect.objectContaining({ accountNo: 'SB-1201', product: 'SB', balancePaise: 12_500_00 })]);
    const book = (await get('/accounts/SB-1201/passbook').expect(200)).body;
    expect(book.account.accountNo).toBe('SB-1201');
    await get(`/accounts/${otherAccountNo}/passbook`).expect(404);
    const loans = (await get('/loans').expect(200)).body;
    expect(loans).toEqual([expect.objectContaining({ loanNo: myLoanNo, status: 'active' })]);
    const loan = (await get(`/loans/${myLoanNo}`).expect(200)).body;
    expect(loan.loanNo).toBe(myLoanNo);
    expect(loan.schedule.length).toBe(12);
    await get(`/loans/${otherLoanNo}`).expect(404);
  });

  it('member and staff sessions never open each other’s pages', async () => {
    const { cookie } = await signInMember('101201', me.mobile);
    await t.request().get('/api/v1/member/me').set('Cookie', staffCookie).expect(401);
    await t.request().get('/api/v1/members').set('Cookie', cookie).expect(401);
    await t.request().get('/api/v1/member/me').expect(401);
  });

  it('sign out ends the session; a deactivated member can no longer sign in', async () => {
    const { cookie } = await signInMember('101201', me.mobile);
    await t.request().post('/api/v1/auth/member/logout').set('Cookie', cookie).expect(204);
    await t.request().get('/api/v1/member/me').set('Cookie', cookie).expect(401);
    await t.db.update(members).set({ status: 'deactivated' }).where(eq(members.id, me.id));
    await t.request().post('/api/v1/auth/member/login').send({ accountNo: '101201', mobile: me.mobile }).expect(401);
    await t.db.update(members).set({ status: 'active' }).where(eq(members.id, me.id));
  });
});
