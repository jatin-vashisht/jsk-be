import { desc, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { accounts } from '../src/modules/accounts/accounts.schema';
import { auditLog } from '../src/modules/audit/audit.schema';
import { transactions } from '../src/modules/cash/cash.schema';
import { memberBankAccounts, memberNominees, members } from '../src/modules/members/members.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { limitsNotEnforced } from './helpers/limits';
import { validRegistration } from './helpers/registration';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/** Register new member (PRD §5.6, §6.3; upstream frontend Dec 2026: one form with the registration receipt). */
const URL = '/api/v1/members';

describe('Register a member', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let cashier: TestStaff;
  let cookie: string;
  let introducer: string;

  const valid = (o: Record<string, unknown> = {}) => validRegistration(introducer, o);
  const post = (body: unknown, c = cookie) => t.request().post(URL).set('Cookie', c).send(body as object);
  const balance = async (no: string) => (await t.db.select().from(accounts).where(eq(accounts.accountNo, no)))[0]?.balancePaise;

  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k', branch: 'BADLI' });
    cookie = await signIn(t, 'meena.k');
    introducer = (await factories(t.db, ref).member({ name: 'Mohan Lal Saini' })).memberNo; // 101001
  });

  it('an introducer is optional: left out or blank, the member registers with none; a wrong one is still refused', async () => {
    const { introducer: _omit, ...withoutIntroducer } = valid();
    const a = await post(withoutIntroducer).expect(201);
    expect(a.body.member.introducer).toBeNull();
    const profile = await t.request().get(`/api/v1/members/${a.body.member.memberNo}`).set('Cookie', cookie).expect(200);
    expect(profile.body.introducer).toBeNull();
    const b = await post(valid({ introducer: '', aadhaar: '234567890124', mobile: '9811111112', pan: 'ABCDE1235F' })).expect(201);
    expect(b.body.member.introducer).toBeNull();
    const c = await post(valid({ introducer: '109999', aadhaar: '234567890125', mobile: '9811111113', pan: 'ABCDE1236F' })).expect(400);
    expect(c.body.fieldErrors.introducer).toBe('No member 109999');
  });

  it('registers the applicant (pending approval, KYC pending) and takes the registration receipt with it', async () => {
    const { body } = await post(valid()).expect(201);
    expect(body.member).toMatchObject({
      memberNo: '101002',
      fullName: 'Test Kumar Singh',
      guardianName: 'Ram Kumar Singh',
      dateOfBirth: '1988-05-20',
      age: 38,
      gender: 'male',
      maritalStatus: 'Married',
      occupation: 'Self-employed',
      monthlyIncome: '₹25,000 – ₹50,000',
      mobile: '9811045672',
      altMobile: null,
      email: 'test.singh@example.com',
      address: { line: 'H.No. 12, Gali 4', locality: 'Swaroop Nagar', city: 'Delhi', district: 'North West Delhi', state: 'Delhi', pinCode: '110042', landmark: 'Near the water tank' },
      residenceType: 'Owned',
      currentAddress: null,
      homeLocation: { lat: 28.7418, lng: 77.1645, accuracyM: 12, mapsLink: null },
      form60: false,
      introducer: { memberNo: '101001', fullName: 'Mohan Lal Saini' },
      compulsoryDepositPaise: 500_00,
      registrationFees: { registrationFeePaise: 0, monthlyDepositPaise: 1_000_00, firstCompulsoryDepositPaise: 500_00, passbookFeePaise: 50_00 },
      membershipType: 'ordinary',
      status: 'pending_approval',
      joinedOn: '2026-11-12',
      branch: { id: ref.branches.BADLI, name: 'Badli Branch' },
      kyc: { status: 'pending', aadhaarMasked: 'XXXX XXXX 7731', panMasked: 'XXXXXX234K' },
      bank: { bankName: 'State Bank of India', accountHolder: 'Test Kumar Singh', accountType: 'Savings', ifsc: 'SBIN0001234', accountMasked: 'XXXX4567' },
      nominee: { name: 'Sunita Singh', relation: 'spouse', sharePct: 100 },
      nominees: [{ name: 'Sunita Singh', relation: 'spouse', dateOfBirth: '1990-02-11', mobile: '9811045673', sharePct: 100, guardianName: null }],
      registeredBy: { staffNo: cashier.staffNo, fullName: cashier.fullName },
    });
    expect(body.member).not.toHaveProperty('sharesApplied');
    expect(body.fees).toEqual({
      lines: [
        { code: 'registration_fee', label: 'Registration fee', amountPaise: 0 },
        { code: 'monthly_deposit', label: 'Monthly deposit', amountPaise: 1_000_00 },
        { code: 'first_cd', label: 'First compulsory deposit', amountPaise: 500_00 },
        { code: 'passbook', label: 'Passbook & ID card', amountPaise: 50_00 },
      ],
      totalPaise: 1_550_00,
    });
    expect(body.feesCollected).toBe(true);
    expect(body.receipt).toMatchObject({ receiptNo: 'RCPT-2026-27-000001', mode: 'cash', accounts: ['CD-1002', 'SB-1002'], totalPaise: 1_550_00 });
    expect(body.member.feesReceiptNo).toBe('RCPT-2026-27-000001');
    // The monthly deposit opens savings, the first compulsory deposit the CD account; ₹0 lines post nothing.
    expect([await balance('SB-1002'), await balance('CD-1002')]).toEqual([1_000_00, 500_00]);
    const txns = await t.db.select().from(transactions).where(eq(transactions.receiptNo, 'RCPT-2026-27-000001'));
    expect(txns.map((x) => [x.type, x.amountPaise]).sort((a, b) => String(a).localeCompare(String(b)))).toEqual([
      ['deposit', 1_000_00],
      ['deposit', 500_00],
      ['fee', 50_00],
    ]);
  });

  it('stores Aadhaar, PAN, the extra ID and the bank account encrypted, never in plain text', async () => {
    const { body } = await post(valid({ extraIdType: 'Voter ID', extraIdNumber: 'DLV1234567' })).expect(201);
    const [m] = await t.db.select().from(members).where(eq(members.memberNo, body.member.memberNo));
    expect(m.aadhaarEnc).not.toContain('452188907731');
    expect(m.aadhaarLast4).toBe('7731');
    expect(m.panEnc).not.toContain('ABCPS1234K');
    expect(m.extraIdEnc).not.toContain('DLV1234567');
    expect(body.member.extraId).toEqual({ type: 'Voter ID', masked: 'XXXX4567' });
    expect(m.aadhaarHash).toMatch(/^[0-9a-f]{64}$/);
    const [b] = await t.db.select().from(memberBankAccounts).where(eq(memberBankAccounts.memberId, m.id));
    expect(b.accountNoEnc).not.toContain('30451234567');
    const [a] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'member.registered')).orderBy(desc(auditLog.at)).limit(1);
    expect(a).toMatchObject({ actorId: cashier.id, recordType: 'member', recordId: body.member.memberNo });
    expect(JSON.stringify(a.after)).not.toContain('452188907731');
    expect(a.after).toMatchObject({ aadhaar: 'XXXX XXXX 7731', membershipType: 'ordinary', introducer: '101001', nominees: 1 });
  });

  it('optional parts: no PAN (Form 60), no bank, a current address, several nominees, ₹0 fees, a nominal member, UPI', async () => {
    const { body } = await post(
      valid({
        noPan: true,
        pan: '',
        accountHolder: '',
        bankAccount: '',
        ifsc: '',
        accountType: '',
        bankName: '',
        upiId: 'test.singh@okaxis',
        sameAddress: false,
        currentAddress: 'Flat 3, Rohini Sector 7',
        currentCity: 'Delhi',
        currentPinCode: '110085',
        location: null,
        mapsLink: 'https://maps.app.goo.gl/abc123',
        nominees: [
          { name: 'Sunita Singh', relation: 'spouse', dateOfBirth: '1990-02-11', mobile: '', share: 60, guardianName: '' },
          { name: 'Aarav Singh', relation: 'son', dateOfBirth: '2015-06-01', mobile: '', share: 40, guardianName: 'Sunita Singh' },
        ],
        membershipType: 'nominal',
        monthlyDepositPaise: 0,
        firstCompulsoryDepositPaise: 0,
        passbookFeePaise: 0,
        paymentMode: 'upi',
        paymentReference: 'UPI-778899',
      }),
    ).expect(201);
    expect(body.member).toMatchObject({
      form60: true,
      kyc: { panMasked: null },
      bank: null,
      upiId: 'test.singh@okaxis',
      currentAddress: { line: 'Flat 3, Rohini Sector 7', city: 'Delhi', pinCode: '110085' },
      homeLocation: { lat: null, lng: null, mapsLink: 'https://maps.app.goo.gl/abc123' },
      membershipType: 'nominal',
    });
    expect(body.member.nominees.map((x: { name: string; sharePct: number; guardianName: string | null }) => [x.name, x.sharePct, x.guardianName])).toEqual([
      ['Sunita Singh', 60, null],
      ['Aarav Singh', 40, 'Sunita Singh'],
    ]);
    // Nothing to collect: no receipt.
    expect(body).toMatchObject({ feesCollected: false, receipt: null, fees: { totalPaise: 0 } });
    expect((await t.db.select().from(memberNominees)).length).toBe(2);
  });

  it('shows the form messages for every wrong field', async () => {
    const { body } = await post({
      fullName: ' ',
      guardianName: '',
      dateOfBirth: '20/05/1988',
      gender: 'x',
      maritalStatus: 'Engaged',
      mobile: '12345',
      email: 'test@',
      occupation: 'Pilot',
      monthlyIncome: 'Lots',
      aadhaar: '1234 5678 9012',
      pan: 'ABC123',
      house: '',
      street: '',
      city: '',
      district: '',
      state: 'Atlantis',
      pinCode: '012345',
      residenceType: 'Tent',
      nominees: [],
      membershipType: 'associate',
      admissionDate: '',
      introducer: 'JSV-M-0001',
      compulsoryDepositPaise: 0,
      registrationFeePaise: -100,
      monthlyDepositPaise: 50,
      firstCompulsoryDepositPaise: 0,
      passbookFeePaise: 0,
      paymentMode: 'card',
      verifiedOriginals: false,
      kycConsent: false,
      acceptedByelaws: false,
    }).expect(400);
    expect(body.fieldErrors).toEqual({
      fullName: "Enter the member's full name",
      guardianName: "Enter father's or husband's name",
      dateOfBirth: 'Enter date of birth',
      gender: 'Select gender',
      maritalStatus: 'Select marital status',
      mobile: 'Enter a valid 10-digit mobile number',
      email: 'Enter a valid email',
      occupation: 'Select occupation',
      monthlyIncome: 'Select monthly income',
      aadhaar: "Aadhaar is 12 digits and can't start with 0 or 1",
      pan: 'PAN looks like ABCDE1234F',
      house: 'Enter house no. and building',
      street: 'Enter street, locality or area',
      city: 'Enter city / village',
      district: 'Enter district',
      state: 'Select state',
      pinCode: 'Enter a valid 6-digit PIN code',
      residenceType: 'Select residence type',
      nominees: 'Add a nominee',
      membershipType: 'Choose a membership type',
      admissionDate: 'Enter the date of admission',
      introducer: 'Pick the member who introduced them',
      compulsoryDepositPaise: 'Enter the monthly deposit',
      registrationFeePaise: 'Enter the amount, or 0 if there is none',
      monthlyDepositPaise: 'Whole rupees only',
      paymentMode: 'Choose how the member is paying',
      verifiedOriginals: 'Confirm this to continue',
      kycConsent: 'Confirm this to continue',
      acceptedByelaws: 'Confirm this to continue',
    });
  });

  it('cross-field rules: bank complete once started, current address, nominee shares and guardians, references, introducer, admission date', async () => {
    const bank = await post(valid({ accountHolder: 'Test', bankAccount: '123', ifsc: '', accountType: '' })).expect(400);
    expect(bank.body.fieldErrors).toEqual({ bankAccount: 'Account number is 9–18 digits', ifsc: 'IFSC looks like SBIN0001234', accountType: 'Select account type' });
    const address = await post(valid({ sameAddress: false })).expect(400);
    expect(address.body.fieldErrors).toEqual({ currentAddress: 'Enter the current address', currentCity: 'Enter city / village', currentPinCode: 'Enter a valid 6-digit PIN code' });
    const shares = await post(valid({ nominees: [{ name: 'A', relation: 'spouse', dateOfBirth: '1990-01-01', share: 60 }] })).expect(400);
    expect(shares.body.fieldErrors).toEqual({ nominees: 'Nominee shares must add up to 100%' });
    const minor = await post(valid({ nominees: [{ name: 'Aarav', relation: 'son', dateOfBirth: '2015-06-01', share: 100, guardianName: '' }] })).expect(400);
    expect(minor.body.fieldErrors).toEqual({ 'nominees.0.guardianName': 'Enter a guardian — the nominee is under 18' });
    const cheque = await post(valid({ paymentMode: 'cheque' })).expect(400);
    expect(cheque.body.fieldErrors).toEqual({ paymentReference: 'Enter the cheque number' });
    const extra = await post(valid({ extraIdType: 'Passport', extraIdNumber: '' })).expect(400);
    expect(extra.body.fieldErrors).toEqual({ extraIdNumber: 'Enter the ID number' });
    const nobody = await post(valid({ introducer: '109999' })).expect(400);
    expect(nobody.body.fieldErrors).toEqual({ introducer: 'No member 109999' });
    await t.db.update(members).set({ status: 'dormant' }).where(eq(members.memberNo, introducer));
    const dormant = await post(valid()).expect(400);
    expect(dormant.body.fieldErrors).toEqual({ introducer: "Mohan Lal Saini isn't an active member" });
    await t.db.update(members).set({ status: 'active' }).where(eq(members.memberNo, introducer));
    const future = await post(valid({ admissionDate: '2026-11-13' })).expect(400);
    expect(future.body.fieldErrors).toEqual({ admissionDate: "The date of admission can't be in the future" });
    expect((await post(valid({ mapsLink: 'http://example.com' })).expect(400)).body.fieldErrors).toEqual({ mapsLink: 'Paste a Google Maps link' });
  });

  it('applicants must be 18 on the day of registration (India date)', async () => {
    const minor = await post(valid({ dateOfBirth: '2008-11-13' })).expect(400);
    expect(minor.body.fieldErrors).toEqual({ dateOfBirth: 'Member must be 18 or older' });
    await post(valid({ dateOfBirth: '2008-11-12' })).expect(201);
    // 11 Nov 23:00 in India is still the 11th: someone born on 12 Nov 2008 is 17 that day.
    t.clock.set('2026-11-11T23:00:00+05:30');
    cookie = await signIn(t, 'meena.k');
    const early = await post(valid({ aadhaar: '552188907731', pan: 'ABCPS1235K', dateOfBirth: '2008-11-12', admissionDate: '2026-11-11' })).expect(400);
    expect(early.body.fieldErrors).toEqual({ dateOfBirth: 'Member must be 18 or older' });
  });

  it('the same Aadhaar or PAN cannot be registered twice; members without a PAN are fine', async () => {
    const first = await post(valid()).expect(201);
    const again = await post(valid({ aadhaar: '452188907731', pan: 'ABCPS9999K' })).expect(409);
    expect(again.body.fieldErrors).toEqual({ aadhaar: `This Aadhaar is already registered (${first.body.member.memberNo})` });
    const pan = await post(valid({ aadhaar: '552188907731', pan: 'ABCPS1234K' })).expect(409);
    expect(pan.body.fieldErrors).toEqual({ pan: `This PAN is already registered (${first.body.member.memberNo})` });
    await post(valid({ aadhaar: '652188907731', pan: '', noPan: true })).expect(201);
    await post(valid({ aadhaar: '752188907731', pan: '', noPan: true })).expect(201);
  });

  it('member numbers keep counting after the highest one, even past 9999', async () => {
    await t.db.update(members).set({ memberNo: '109999' }).where(eq(members.memberNo, introducer));
    const { body } = await post(valid({ introducer: '109999' })).expect(201);
    expect(body.member.memberNo).toBe('1010000');
  });

  it('needs members.create; staff who cannot take cash register the member and leave the receipt to the counter', async () => {
    await t.request().post(URL).send(valid()).expect(401);
    const de = await createStaff(t.db, ref, { role: 'DATA_ENTRY' });
    const { body } = await post(valid(), await signIn(t, de.username)).expect(201);
    expect(body).toMatchObject({ feesCollected: false, receipt: null, fees: { totalPaise: 1_550_00 } });
    // The cashier collects it later from the amounts typed on the form.
    const later = await t.request().post(`${URL}/${body.member.memberNo}/fees`).set('Cookie', cookie).send({ mode: 'cash' }).expect(201);
    expect(later.body).toMatchObject({ totalPaise: 1_550_00, accounts: ['CD-1002', 'SB-1002'] });
    for (const role of ['ACCOUNTANT', 'LOAN_OFFICER', 'RECOVERY_AGENT'] as const) {
      const s = await createStaff(t.db, ref, { role });
      await post(valid(), await signIn(t, s.username)).expect(403);
    }
  });

  it('form options: states, relations, membership types, branches, the next account number and the usual charges', async () => {
    const { body } = await t.request().get(`${URL}/form-options`).set('Cookie', cookie).expect(200);
    expect(body.nextMemberNo).toBe('101002');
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
    expect(body.branches).toEqual([
      { code: 'HO', name: 'Head Office, Badli' },
      { code: 'BADLI', name: 'Badli Branch' },
    ]);
    expect(body.fees).toEqual({ registrationFeePaise: 0, monthlyDepositPaise: 1_000_00, firstCompulsoryDepositPaise: 500_00, passbookFeePaise: 50_00 });
  });

  it('the first member of a new society is account number 100001', async () => {
    await t.db.delete(members);
    const { body } = await t.request().get(`${URL}/form-options`).set('Cookie', cookie).expect(200);
    expect(body.nextMemberNo).toBe('100001');
  });
});
