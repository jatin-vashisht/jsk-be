import { desc, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { auditLog } from '../src/modules/audit/audit.schema';
import { memberBankAccounts, memberNominees, members } from '../src/modules/members/members.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Register new member (PRD §5.6, §6.3). */
const URL = '/api/v1/members';

describe('Register a member', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let cashier: TestStaff;
  let cookie: string;

  const valid = () => ({
    fullName: 'Test Kumar Singh',
    guardianName: 'Ram Kumar Singh',
    dateOfBirth: '1988-05-20',
    gender: 'male',
    occupation: 'Shopkeeper',
    mobile: '9811045672',
    email: 'test.singh@example.com',
    aadhaar: '4521 8890 7731',
    pan: 'abcps1234k',
    addressLine: 'H.No. 12, Gali 4, Swaroop Nagar',
    locality: 'Badli',
    city: 'Delhi',
    state: 'Delhi',
    pinCode: '110042',
    membershipType: 'ordinary',
    shares: 2,
    nomineeName: 'Sunita Singh',
    nomineeRelation: 'spouse',
    bankAccount: '30451234567',
    ifsc: 'sbin0001234',
    bankName: 'State Bank of India',
    declaration: true,
  });
  const post = (body: unknown, c = cookie) => t.request().post(URL).set('Cookie', c).send(body as object);

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k', branch: 'BADLI' });
    cookie = await signIn(t, 'meena.k');
  });

  it('registers the applicant as pending approval with KYC pending, and lists the fees to collect', async () => {
    const f = factories(t.db, ref);
    await f.member(); // JSV-M-1001 exists → the next number is 1002
    const { body } = await post(valid()).expect(201);
    expect(body.member).toMatchObject({
      memberNo: 'JSV-M-1002',
      fullName: 'Test Kumar Singh',
      guardianName: 'Ram Kumar Singh',
      dateOfBirth: '1988-05-20',
      age: 38,
      gender: 'male',
      mobile: '9811045672',
      email: 'test.singh@example.com',
      address: { line: 'H.No. 12, Gali 4, Swaroop Nagar', locality: 'Badli', city: 'Delhi', state: 'Delhi', pinCode: '110042' },
      membershipType: 'ordinary',
      sharesApplied: 2,
      status: 'pending_approval',
      joinedOn: '2026-11-12',
      isNew: true,
      branch: { id: ref.branches.BADLI, name: 'Badli Branch' },
      kyc: { status: 'pending', method: null, verifiedAt: null, verifiedBy: null, aadhaarMasked: 'XXXX XXXX 7731', panMasked: 'XXXXXX234K' },
      approval: null,
      bank: { bankName: 'State Bank of India', branchName: null, ifsc: 'SBIN0001234', accountMasked: 'XXXX4567' },
      nominee: { name: 'Sunita Singh', relation: 'spouse', dateOfBirth: null, mobile: null, sharePct: 100 },
      registeredBy: { staffNo: cashier.staffNo, fullName: cashier.fullName },
    });
    // Fees come from Society settings → Fees (₹100 + 2 × ₹100 + ₹500 + ₹50). Collecting them needs the Cash module.
    expect(body.fees).toEqual({
      lines: [
        { code: 'admission', label: 'Admission fee', amountPaise: 100_00 },
        { code: 'shares', label: 'Share capital (2 × ₹100)', amountPaise: 200_00 },
        { code: 'first_cd', label: 'First compulsory deposit', amountPaise: 500_00 },
        { code: 'passbook', label: 'Passbook & ID card', amountPaise: 50_00 },
      ],
      totalPaise: 850_00,
    });
    expect(body.feesCollected).toBe(false);
  });

  it('stores Aadhaar, PAN and the bank account encrypted, never in plain text', async () => {
    const { body } = await post(valid()).expect(201);
    const [m] = await t.db.select().from(members).where(eq(members.memberNo, body.member.memberNo));
    expect(m.aadhaarEnc).not.toContain('452188907731');
    expect(m.aadhaarLast4).toBe('7731');
    expect(m.panEnc).not.toContain('ABCPS1234K');
    expect(m.aadhaarHash).toMatch(/^[0-9a-f]{64}$/);
    const [b] = await t.db.select().from(memberBankAccounts).where(eq(memberBankAccounts.memberId, m.id));
    expect(b.accountNoEnc).not.toContain('30451234567');
    expect(b.accountLast4).toBe('4567');
    const [n] = await t.db.select().from(memberNominees).where(eq(memberNominees.memberId, m.id));
    expect(n.sharePct).toBe(100);
    const [a] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'member.registered')).orderBy(desc(auditLog.at)).limit(1);
    expect(a).toMatchObject({ actorId: cashier.id, recordType: 'member', recordId: body.member.memberNo });
    expect(JSON.stringify(a.after)).not.toContain('452188907731');
    expect(a.after).toMatchObject({ aadhaar: 'XXXX XXXX 7731', membershipType: 'ordinary', shares: 2 });
  });

  it('blank optional fields are stored as empty; a nominal member works too', async () => {
    const { body } = await post({ ...valid(), email: '', occupation: '', locality: '', bankName: '', membershipType: 'nominal', shares: 1 }).expect(201);
    expect(body.member).toMatchObject({ email: null, occupation: null, membershipType: 'nominal', address: { locality: null }, bank: { bankName: null } });
    expect(body.fees.totalPaise).toBe(750_00);
  });

  it('shows the form messages for every wrong field', async () => {
    const { body } = await post({
      fullName: ' ',
      guardianName: '',
      dateOfBirth: '20/05/1988',
      gender: 'x',
      mobile: '12345',
      email: 'test@',
      aadhaar: '1234 5678 9012',
      pan: 'ABC123',
      addressLine: '',
      city: '',
      state: 'Atlantis',
      pinCode: '012345',
      membershipType: 'associate',
      shares: 0,
      nomineeName: '',
      nomineeRelation: 'cousin',
      bankAccount: '1234',
      ifsc: 'SBIN1234',
      declaration: false,
    }).expect(400);
    expect(body.fieldErrors).toEqual({
      fullName: "Enter the member's full name",
      guardianName: "Enter father's or spouse's name",
      dateOfBirth: 'Enter date of birth',
      gender: 'Select gender',
      mobile: 'Enter a valid 10-digit mobile number',
      email: 'Enter a valid email',
      aadhaar: "Aadhaar is 12 digits and can't start with 0 or 1",
      pan: 'PAN looks like ABCDE1234F',
      addressLine: 'Enter the address',
      city: 'Enter city / village',
      state: 'Select state',
      pinCode: 'Enter a valid 6-digit PIN code',
      membershipType: 'Choose a membership type',
      shares: 'At least 1 share',
      nomineeName: "Enter nominee's name",
      nomineeRelation: 'Select relation',
      bankAccount: 'Account number is 9–18 digits',
      ifsc: 'IFSC looks like SBIN0001234',
      declaration: 'Confirm the declaration to continue',
    });
    const shares = await post({ ...valid(), shares: 1.5 }).expect(400);
    expect(shares.body.fieldErrors).toEqual({ shares: 'Whole shares only' });
    const many = await post({ ...valid(), shares: 501 }).expect(400);
    expect(many.body.fieldErrors).toEqual({ shares: 'Up to 500 shares' });
  });

  it('applicants must be 18 on the day of registration (India date)', async () => {
    const minor = await post({ ...valid(), dateOfBirth: '2008-11-13' }).expect(400);
    expect(minor.body.fieldErrors).toEqual({ dateOfBirth: 'Member must be 18 or older' });
    await post({ ...valid(), dateOfBirth: '2008-11-12' }).expect(201);
    // 11 Nov 23:00 in India is still the 11th: someone born on 12 Nov 2008 is 17 that day.
    t.clock.set('2026-11-11T23:00:00+05:30');
    cookie = await signIn(t, 'meena.k');
    const early = await post({ ...valid(), aadhaar: '552188907731', pan: 'ABCPS1235K', dateOfBirth: '2008-11-12' }).expect(400);
    expect(early.body.fieldErrors).toEqual({ dateOfBirth: 'Member must be 18 or older' });
  });

  it('the same Aadhaar or PAN cannot be registered twice', async () => {
    const first = await post(valid()).expect(201);
    const again = await post({ ...valid(), aadhaar: '452188907731', pan: 'ABCPS9999K' }).expect(409);
    expect(again.body.fieldErrors).toEqual({ aadhaar: `This Aadhaar is already registered (${first.body.member.memberNo})` });
    const pan = await post({ ...valid(), aadhaar: '552188907731', pan: 'ABCPS1234K' }).expect(409);
    expect(pan.body.fieldErrors).toEqual({ pan: `This PAN is already registered (${first.body.member.memberNo})` });
  });

  it('member numbers keep counting after the highest one, even past 9999', async () => {
    const f = factories(t.db, ref);
    const m = await f.member();
    await t.db.update(members).set({ memberNo: 'JSV-M-9999' }).where(eq(members.id, m.id));
    const { body } = await post(valid()).expect(201);
    expect(body.member.memberNo).toBe('JSV-M-10000');
  });

  it('needs members.create: cashiers and data entry can register; accountants, loan officers and recovery agents cannot', async () => {
    await t.request().post(URL).send(valid()).expect(401);
    const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
    await post({ ...valid() }, await signIn(t, de.username)).expect(201);
    for (const role of ['ACCOUNTANT', 'LOAN_OFFICER', 'RECOVERY_AGENT'] as const) {
      const s = await createStaff(t.db, ref, { role });
      await post(valid(), await signIn(t, s.username)).expect(403);
    }
  });

  it('form options: states, relations, membership types, the next member number and the fees per share', async () => {
    const { body } = await t.request().get(`${URL}/form-options`).set('Cookie', cookie).expect(200);
    expect(body.nextMemberNo).toBe('JSV-M-1001');
    expect(body.states).toHaveLength(36);
    expect(body.states).toContain('Delhi');
    expect(body.relations).toEqual([
      { value: 'spouse', label: 'Spouse' },
      { value: 'son', label: 'Son' },
      { value: 'daughter', label: 'Daughter' },
      { value: 'father', label: 'Father' },
      { value: 'mother', label: 'Mother' },
      { value: 'sibling', label: 'Brother / Sister' },
      { value: 'other', label: 'Other' },
    ]);
    expect(body.membershipTypes).toEqual([
      { value: 'ordinary', label: 'Ordinary', description: 'Voting rights; deposits and loans' },
      { value: 'nominal', label: 'Nominal', description: 'Deposits only; no voting' },
    ]);
    expect(body.fees).toEqual({ admissionFeePaise: 100_00, shareValuePaise: 100_00, firstCompulsoryDepositPaise: 500_00, passbookFeePaise: 50_00 });
  });
});
