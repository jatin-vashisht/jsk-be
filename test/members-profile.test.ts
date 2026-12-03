import { desc, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { accounts } from '../src/modules/accounts/accounts.schema';
import { auditLog } from '../src/modules/audit/audit.schema';
import { memberBankAccounts, members } from '../src/modules/members/members.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Member profile, edit with history, KYC check, committee decision, deactivation checks (PRD §5.7, §5.9, §5.10, §6.3). */
const URL = '/api/v1/members';

describe('Member profile and lifecycle', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let bm: TestStaff;
  let cashier: TestStaff;
  let bmCookie: string;
  let cashierCookie: string;
  let deCookie: string;
  let memberNo: string;

  const registration = {
    fullName: 'Test Kumar Singh',
    guardianName: 'Ram Kumar Singh',
    dateOfBirth: '1988-05-20',
    gender: 'male',
    occupation: 'Shopkeeper',
    mobile: '9811045672',
    email: '',
    aadhaar: '452188907731',
    pan: 'ABCPS1234K',
    addressLine: 'H.No. 12, Gali 4',
    locality: 'Swaroop Nagar',
    city: 'Delhi',
    state: 'Delhi',
    pinCode: '110042',
    membershipType: 'ordinary',
    shares: 1,
    nomineeName: 'Sunita Singh',
    nomineeRelation: 'spouse',
    bankAccount: '30451234590',
    ifsc: 'SBIN0001234',
    bankName: 'State Bank of India',
    declaration: true,
  };
  const get = (path: string, c = cashierCookie) => t.request().get(`${URL}/${path}`).set('Cookie', c);
  const post = (path: string, body: unknown, c = bmCookie) => t.request().post(`${URL}/${path}`).set('Cookie', c).send(body as object);
  const patch = (body: unknown, c = deCookie) => t.request().patch(`${URL}/${memberNo}`).set('Cookie', c).send(body as object);
  const lastAudit = async (action: string) => (await t.db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(desc(auditLog.at)).limit(1))[0];

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    bm = await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s' });
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY', username: 'pooja.r' });
    bmCookie = await signIn(t, 'priya.s');
    cashierCookie = await signIn(t, 'meena.k');
    deCookie = await signIn(t, de.username);
    const r = await t.request().post(URL).set('Cookie', cashierCookie).send(registration).expect(201);
    memberNo = r.body.member.memberNo;
  });

  describe('profile', () => {
    it('shows details with identity numbers masked, and money summaries from accounts, loans and guarantees', async () => {
      const f = factories(t.db, ref);
      const [m] = await t.db.select().from(members).where(eq(members.memberNo, memberNo));
      await t.db.update(members).set({ status: 'active', kycStatus: 'verified' }).where(eq(members.id, m.id));
      await f.account(m.id, { product: 'SB', balance: 45_000, no: 'SB-1001' });
      await f.account(m.id, { product: 'CD', balance: 12_000, no: 'CD-1001' });
      await f.account(m.id, { product: 'SHARE', balance: 2_000, no: 'SH-1001' });
      await f.account(m.id, { product: 'RD', balance: 5_000, status: 'closed', no: 'RD-1001-01' });
      const { loan } = await f.loan(m.id, { principal: 60_000, months: 12, issuedOn: '2026-06-01', firstDue: '2026-07-10', paidCount: 4, scheme: 'BUSINESS' });
      const borrower = await f.member({ name: 'Rajesh Yadav', no: 'JSV-M-2001' });
      const { loan: guaranteed } = await f.loan(borrower.id, { principal: 50_000, months: 12, issuedOn: '2026-05-01', firstDue: '2026-06-10', paidCount: 5 });
      await f.guarantor(guaranteed.id, m.id, 'blocked');

      const { body } = await get(memberNo).expect(200);
      expect(body).toMatchObject({
        memberNo,
        status: 'active',
        kyc: { status: 'verified', aadhaarMasked: 'XXXX XXXX 7731', panMasked: 'XXXXXX234K' },
        bank: { accountMasked: 'XXXX4590', ifsc: 'SBIN0001234' },
        summary: {
          depositsPaise: 57_000_00,
          depositAccounts: 2,
          activeLoans: 1,
          loanOutstandingPaise: loan.principalOutstandingPaise,
          nextEmiDate: '2026-11-10',
          shareCapitalPaise: 2_000_00,
          shares: 20,
          guaranteeingPaise: 2_400_00,
          guaranteeingLoans: 1,
        },
      });
      expect(body.accounts.map((a: { accountNo: string; status: string }) => `${a.accountNo}:${a.status}`)).toEqual(['SB-1001:active', 'CD-1001:active', 'SH-1001:active', 'RD-1001-01:closed']);
      expect(body.loans).toEqual([
        expect.objectContaining({ loanNo: loan.loanNo, scheme: 'Business', status: 'active', emisPaid: 4, tenureMonths: 12, nextDueOn: '2026-11-10', overdueEmis: 1 }),
      ]);
      expect(body.guarantees).toEqual([
        { loanNo: guaranteed.loanNo, borrower: { memberNo: borrower.memberNo, fullName: 'Rajesh Yadav' }, blockedPaise: 2_400_00, guaranteeStatus: 'blocked', loanStatus: 'active' },
      ]);
      expect(JSON.stringify(body)).not.toContain('452188907731');
      expect(JSON.stringify(body)).not.toContain('30451234590');
    });

    it('an older record without KYC, nominee or bank details still shows, and editing adds them', async () => {
      const f = factories(t.db, ref);
      const old = await f.member({ name: 'Naresh Bansal', no: 'JSV-M-0389' });
      await t.db.update(members).set({ kycVerifiedByStaffId: '00000000-0000-7000-8000-000000000009' }).where(eq(members.id, old.id));
      await f.account(old.id, { product: 'SB', balance: 100, no: 'SB-0389-B' });
      await f.account(old.id, { product: 'SB', balance: 200, no: 'SB-0389-A' });
      const { body } = await get('jsv-m-0389').expect(200);
      expect(body).toMatchObject({ dateOfBirth: null, age: null, bank: null, nominee: null, kyc: { aadhaarMasked: null, panMasked: null, verifiedBy: null }, registeredBy: null });
      expect(body.accounts.map((a: { accountNo: string }) => a.accountNo)).toEqual(['SB-0389-A', 'SB-0389-B']);

      const edit = (b: object) => t.request().patch(`${URL}/JSV-M-0389`).set('Cookie', deCookie).send({ reason: 'Adding missing details', ...b });
      expect((await edit({ bankName: 'SBI' }).expect(400)).body.fieldErrors).toEqual({ newBankAccount: 'Enter the account number' });
      expect((await edit({ newBankAccount: '30451234590' }).expect(400)).body.fieldErrors).toEqual({ ifsc: 'IFSC looks like SBIN0001234' });
      expect((await edit({ nomineeName: 'Kamla Bansal' }).expect(400)).body.fieldErrors).toEqual({ nomineeRelation: 'Select relation' });
      expect((await edit({ nomineeRelation: 'spouse' }).expect(400)).body.fieldErrors).toEqual({ nomineeName: "Enter nominee's name" });
      const saved = await edit({ newBankAccount: '30451234590', ifsc: 'SBIN0001234', nomineeName: 'Kamla Bansal', nomineeRelation: 'spouse' }).expect(200);
      expect(saved.body).toMatchObject({ bank: { accountMasked: 'XXXX4590', ifsc: 'SBIN0001234' }, nominee: { name: 'Kamla Bansal', relation: 'spouse', sharePct: 100 } });
      const history = await get('JSV-M-0389/changes').expect(200);
      expect(history.body.items.map((c: { field: string; oldValue: string | null }) => [c.field, c.oldValue])).toEqual([
        ['nomineeName', null],
        ['nomineeRelation', null],
        ['ifsc', null],
        ['bankAccount', null],
      ]);
    });

    it('404 for an unknown member number', async () => {
      const r = await get('JSV-M-9999').expect(404);
      expect(r.body.message).toBe('Member not found.');
    });
  });

  describe('edit (contact, address, nominee, bank) with a reason', () => {
    it('saves the changes and records each field in the history (bank numbers masked)', async () => {
      const { body } = await patch({ mobile: '9871266104', city: 'New Delhi', nomineeRelation: 'son', nomineeName: 'Arjun Singh', newBankAccount: '501002345678', ifsc: 'hdfc0000123', bankName: 'HDFC Bank', reason: 'Member shifted house; new mobile number' }).expect(200);
      expect(body).toMatchObject({ mobile: '9871266104', address: { city: 'New Delhi' }, nominee: { name: 'Arjun Singh', relation: 'son' }, bank: { bankName: 'HDFC Bank', ifsc: 'HDFC0000123', accountMasked: 'XXXX5678' } });

      const history = await get(`${memberNo}/changes`).expect(200);
      expect(history.body.items.map((c: { field: string; oldValue: string; newValue: string }) => [c.field, c.oldValue, c.newValue])).toEqual([
        ['mobile', '9811045672', '9871266104'],
        ['city', 'Delhi', 'New Delhi'],
        ['nomineeName', 'Sunita Singh', 'Arjun Singh'],
        ['nomineeRelation', 'spouse', 'son'],
        ['bankName', 'State Bank of India', 'HDFC Bank'],
        ['ifsc', 'SBIN0001234', 'HDFC0000123'],
        ['bankAccount', 'XXXX4590', 'XXXX5678'],
      ]);
      expect(history.body.items[0]).toMatchObject({ label: 'Mobile', reason: 'Member shifted house; new mobile number', changedBy: { fullName: expect.stringContaining('DATA_ENTRY') } });

      // The old bank account is kept (for past payouts) but is no longer the one on file.
      const [m] = await t.db.select().from(members).where(eq(members.memberNo, memberNo));
      const banks = await t.db.select().from(memberBankAccounts).where(eq(memberBankAccounts.memberId, m.id));
      expect(banks).toHaveLength(2);
      expect(banks.filter((b) => b.validTo === null)).toHaveLength(1);
      const a = await lastAudit('member.updated');
      expect(a.reason).toBe('Member shifted house; new mobile number');
      expect(JSON.stringify(a)).not.toContain('501002345678');
    });

    it('an address-only change leaves the bank and nominee alone', async () => {
      const { body } = await patch({ addressLine: 'H.No. 44, Gali 2', locality: 'Samaypur', reason: 'Moved within Badli' }).expect(200);
      expect(body).toMatchObject({ address: { line: 'H.No. 44, Gali 2', locality: 'Samaypur' }, bank: { accountMasked: 'XXXX4590' }, nominee: { name: 'Sunita Singh' } });
      const [m] = await t.db.select().from(members).where(eq(members.memberNo, memberNo));
      expect(await t.db.select().from(memberBankAccounts).where(eq(memberBankAccounts.memberId, m.id))).toHaveLength(1);
    });

    it('a blank new account number keeps the account on file', async () => {
      const { body } = await patch({ bankName: 'SBI', newBankAccount: '', reason: 'Bank name shortened' }).expect(200);
      expect(body.bank).toMatchObject({ bankName: 'SBI', accountMasked: 'XXXX4590' });
    });

    it('needs a reason and real changes; identity fields are not editable here', async () => {
      const noReason = await patch({ mobile: '9871266104', reason: 'abc' }).expect(400);
      expect(noReason.body.fieldErrors).toEqual({ reason: 'Note why the details changed (kept in the audit log)' });
      const bad = await patch({ mobile: '1234', email: 'x@', pinCode: '0123', ifsc: 'X', newBankAccount: '12', addressLine: ' ', reason: 'Testing errors' }).expect(400);
      expect(bad.body.fieldErrors).toEqual({
        mobile: 'Enter a valid 10-digit mobile number',
        email: 'Enter a valid email',
        addressLine: 'Enter the address',
        pinCode: 'Enter a valid 6-digit PIN code',
        ifsc: 'IFSC looks like SBIN0001234',
        newBankAccount: 'Account number is 9–18 digits',
      });
      const nothing = await patch({ reason: 'Nothing really' }).expect(400);
      expect(nothing.body.code).toBe('NOTHING_TO_UPDATE');
      // Identity fields are ignored (re-KYC isn't built); the same values write no history.
      await patch({ fullName: 'Someone Else', aadhaar: '552188907731', mobile: '9811045672', reason: 'Same mobile again' }).expect(200);
      const history = await get(`${memberNo}/changes`).expect(200);
      expect(history.body.items).toEqual([]);
      expect((await get(memberNo).expect(200)).body.fullName).toBe('Test Kumar Singh');
    });

    it('needs members.edit (cashiers have view + create only); a closed membership is read-only', async () => {
      await patch({ mobile: '9871266104', reason: 'Cashier tries' }, cashierCookie).expect(403);
      await t.db.update(members).set({ status: 'deactivated', deactivatedOn: '2026-11-01' }).where(eq(members.memberNo, memberNo));
      const r = await patch({ mobile: '9871266104', reason: 'Too late now' }).expect(409);
      expect(r.body).toMatchObject({ code: 'MEMBER_CLOSED', message: 'This membership is closed; its record is read-only.' });
      await t.request().patch(`${URL}/JSV-M-9999`).set('Cookie', deCookie).send({ mobile: '9871266104', reason: 'Unknown member' }).expect(404);
    });
  });

  describe('KYC check and committee decision', () => {
    it('KYC verified in person → approved with the committee resolution → active', async () => {
      const early = await post(`${memberNo}/approve`, { approvedOn: '2026-11-12', resolutionNo: 'MC/2026/41' }).expect(409);
      expect(early.body).toMatchObject({ code: 'KYC_NOT_VERIFIED', message: 'Verify the KYC documents first.' });

      const k = await post(`${memberNo}/kyc/verify`, {}).expect(200);
      expect(k.body.kyc).toMatchObject({ status: 'verified', method: 'in_person', verifiedAt: new Date('2026-11-12T12:00:00+05:30').toISOString(), verifiedBy: { staffNo: bm.staffNo } });
      const twice = await post(`${memberNo}/kyc/verify`, {}).expect(409);
      expect(twice.body.code).toBe('KYC_ALREADY_VERIFIED');

      const noRef = await post(`${memberNo}/approve`, { approvedOn: '2026-11-12', resolutionNo: ' ' }).expect(400);
      expect(noRef.body.fieldErrors).toEqual({ resolutionNo: 'Enter the committee resolution number' });
      const future = await post(`${memberNo}/approve`, { approvedOn: '2026-11-13', resolutionNo: 'MC/2026/41' }).expect(400);
      expect(future.body.fieldErrors).toEqual({ approvedOn: "The meeting date can't be in the future" });
      const before = await post(`${memberNo}/approve`, { approvedOn: '2026-11-11', resolutionNo: 'MC/2026/41' }).expect(400);
      expect(before.body.fieldErrors).toEqual({ approvedOn: "The meeting date can't be before the application (12 Nov 2026)" });

      const ok = await post(`${memberNo}/approve`, { approvedOn: '2026-11-12', resolutionNo: 'MC/2026/41' }).expect(200);
      expect(ok.body).toMatchObject({ status: 'active', approval: { approvedOn: '2026-11-12', resolutionNo: 'MC/2026/41', approvedBy: { staffNo: bm.staffNo } } });
      const again = await post(`${memberNo}/approve`, { approvedOn: '2026-11-12', resolutionNo: 'MC/2026/41' }).expect(409);
      expect(again.body).toMatchObject({ code: 'NOT_PENDING', message: 'This application is not waiting for approval.' });

      const activity = await get(`${memberNo}/activity`).expect(200);
      expect(activity.body.items.map((i: { title: string }) => i.title)).toEqual([
        'Membership approved (resolution MC/2026/41)',
        'KYC documents verified in person',
        'Registered · waiting for committee approval',
      ]);
      expect(activity.body.items[0]).toMatchObject({ action: 'member.approved', by: bm.fullName, at: expect.any(String) });
    });

    it('re-KYC due can be verified again', async () => {
      await t.db.update(members).set({ kycStatus: 'rekyc_due' }).where(eq(members.memberNo, memberNo));
      const { body } = await post(`${memberNo}/kyc/verify`, { method: 'in_person' }).expect(200);
      expect(body.kyc.status).toBe('verified');
    });

    it('only applications waiting for approval can be rejected', async () => {
      await t.db.update(members).set({ status: 'active' }).where(eq(members.memberNo, memberNo));
      const r = await post(`${memberNo}/reject`, { reason: 'Changed our mind' }).expect(409);
      expect(r.body.code).toBe('NOT_PENDING');
    });

    it('an application can be rejected with a reason', async () => {
      const short = await post(`${memberNo}/reject`, { reason: 'no' }).expect(400);
      expect(short.body.fieldErrors).toEqual({ reason: 'Give a reason (at least 5 characters) for the audit log.' });
      const { body } = await post(`${memberNo}/reject`, { reason: 'Committee declined: incomplete address proof' }).expect(200);
      expect(body).toMatchObject({ status: 'rejected', rejection: { rejectedOn: '2026-11-12', reason: 'Committee declined: incomplete address proof' } });
      await post(`${memberNo}/reject`, { reason: 'Second time' }).expect(409);
      await post(`${memberNo}/kyc/verify`, {}).expect(409);
      const list = await t.request().get(URL).set('Cookie', bmCookie).expect(200);
      expect(list.body.total).toBe(0); // rejected applications leave the register
    });

    it('needs members.approve: branch managers yes, cashiers and data entry no', async () => {
      await post(`${memberNo}/kyc/verify`, {}, cashierCookie).expect(403);
      await post(`${memberNo}/approve`, { approvedOn: '2026-11-12', resolutionNo: 'X' }, deCookie).expect(403);
      await post(`${memberNo}/reject`, { reason: 'Cashier tries' }, cashierCookie).expect(403);
      await post('JSV-M-9999/kyc/verify', {}).expect(404);
    });
  });

  describe('deactivation checks', () => {
    it('all clear for a member with no loans, guarantees, liens or dues', async () => {
      const { body } = await get(`${memberNo}/deactivation-checks`).expect(200);
      expect(body).toEqual({
        checks: [
          { code: 'no_loans', ok: true, title: 'No active or pending loans', detail: 'No running loans' },
          { code: 'not_guarantor', ok: true, title: 'Not a guarantor on any running loan', detail: 'Never stood guarantee' },
          { code: 'no_liens', ok: true, title: 'No funds blocked as security', detail: 'No lien on any deposit account' },
          { code: 'no_dues', ok: true, title: 'No pending EMIs, fees or penalties', detail: 'All dues cleared' },
        ],
        warnings: [],
        clear: 4,
        total: 4,
        allClear: true,
      });
    });

    it('lists what blocks deactivation', async () => {
      const f = factories(t.db, ref);
      const [m] = await t.db.select().from(members).where(eq(members.memberNo, memberNo));
      const { loan } = await f.loan(m.id, { principal: 60_000, months: 12, issuedOn: '2026-06-01', firstDue: '2026-07-10', paidCount: 3 });
      const sb = await f.account(m.id, { product: 'SB', balance: 50_000, no: 'SB-1001' });
      await t.db.update(accounts).set({ blockedPaise: 40_000_00 }).where(eq(accounts.id, sb.id));
      await f.account(m.id, { product: 'FD', balance: 100_000, no: 'FD-1001-01' });
      const borrower = await f.member({ name: 'Rajesh Yadav', no: 'JSV-M-2001' });
      const { loan: g } = await f.loan(borrower.id, { principal: 50_000 });
      await f.guarantor(g.id, m.id, 'blocked');

      const { body } = await get(`${memberNo}/deactivation-checks`).expect(200);
      expect(body.checks).toEqual([
        { code: 'no_loans', ok: false, title: 'No active or pending loans', detail: `${loan.loanNo} (active)` },
        { code: 'not_guarantor', ok: false, title: 'Not a guarantor on any running loan', detail: `Guaranteeing ${g.loanNo} — replace the guarantor first` },
        { code: 'no_liens', ok: false, title: 'No funds blocked as security', detail: '₹40,000 blocked in SB-1001' },
        { code: 'no_dues', ok: false, title: 'No pending EMIs, fees or penalties', detail: `${loan.loanNo} overdue 33 days` },
      ]);
      expect(body.warnings).toEqual([{ code: 'premature_fd', title: 'Fixed deposit FD-1001-01 will be closed early', detail: 'Closing it now pays 1% less interest (premature closure)' }]);
      expect(body).toMatchObject({ clear: 0, total: 4, allClear: false });
    });

    it('a released guarantee is mentioned but does not block', async () => {
      const f = factories(t.db, ref);
      const [m] = await t.db.select().from(members).where(eq(members.memberNo, memberNo));
      const borrower = await f.member({ name: 'Rajesh Yadav', no: 'JSV-M-2001' });
      const { loan: g } = await f.loan(borrower.id, { principal: 50_000, status: 'closed' });
      await f.guarantor(g.id, m.id, 'released');
      const { body } = await get(`${memberNo}/deactivation-checks`).expect(200);
      expect(body.checks[1]).toEqual({ code: 'not_guarantor', ok: true, title: 'Not a guarantor on any running loan', detail: `Guarantee on ${g.loanNo} released` });
    });

    it('not for a membership that is already closed', async () => {
      await t.db.update(members).set({ status: 'deactivated', deactivatedOn: '2026-11-01' }).where(eq(members.memberNo, memberNo));
      const r = await get(`${memberNo}/deactivation-checks`).expect(409);
      expect(r.body.code).toBe('MEMBER_CLOSED');
    });
  });
});
