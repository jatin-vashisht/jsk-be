import { normalizeHeader, parseImportDate, parseImportRow } from './import-rules';

const TODAY = '2026-11-12';

describe('members CSV import rules', () => {
  it('reads common header spellings', () => {
    expect(normalizeHeader(' Full Name ')).toBe('full_name');
    expect(normalizeHeader('Name')).toBe('full_name');
    expect(normalizeHeader('Phone')).toBe('mobile');
    expect(normalizeHeader('Admission date')).toBe('joined_on');
    expect(normalizeHeader('A/c No')).toBe('account_no');
    expect(normalizeHeader('PIN')).toBe('pin_code');
    expect(normalizeHeader('DOB')).toBe('date_of_birth');
    expect(normalizeHeader('Something else')).toBe('something_else');
  });

  it('reads dates as people write them and refuses impossible ones', () => {
    expect(parseImportDate('2026-03-15')).toBe('2026-03-15');
    expect(parseImportDate('15/03/2026')).toBe('2026-03-15');
    expect(parseImportDate('5-3-2026')).toBe('2026-03-05');
    expect(parseImportDate('15.03.2026')).toBe('2026-03-15');
    expect(parseImportDate('31/02/2026')).toBeNull();
    expect(parseImportDate('March 2026')).toBeNull();
  });

  it('a full row becomes a member', () => {
    const r = parseImportRow(
      { 'Account No': '100412', Name: ' Sunita  Devi ', 'Father or husband name': 'Ram Prakash', DOB: '20/05/1990', Gender: 'F', Mobile: '+91 98110 45672', Email: 'Sunita@Example.com', Aadhaar: '5234 5678 9012', PAN: 'abcpd1234q', Address: 'H.No. 7, Gali 2', City: 'Delhi', District: 'North West Delhi', State: 'Delhi', 'Pin code': '110042', 'Membership type': 'Ordinary', 'Joined on': '01/04/2021', 'Branch code': 'HO', 'Nominee name': 'Ram Prakash', 'Nominee relation': 'Husband', 'Compulsory monthly': '500', 'Open savings': 'yes' },
      TODAY,
    );
    expect(r).toEqual({
      ok: true,
      value: {
        accountNo: '100412', fullName: 'Sunita Devi', fatherSpouseName: 'Ram Prakash', dateOfBirth: '1990-05-20', gender: 'female', mobile: '9811045672', email: 'sunita@example.com',
        aadhaar: '523456789012', pan: 'ABCPD1234Q', address: 'H.No. 7, Gali 2', city: 'Delhi', district: 'North West Delhi', state: 'Delhi', pinCode: '110042', membershipType: 'ordinary',
        joinedOn: '2021-04-01', branchCode: 'HO', nominee: { name: 'Ram Prakash', relation: 'spouse' }, compulsoryMonthlyPaise: 500_00, openSavings: true,
      },
    });
  });

  it('only name, mobile and joining date are required', () => {
    const r = parseImportRow({ full_name: 'Mohan Lal', mobile: '9876500001', joined_on: '2020-01-10' }, TODAY);
    expect(r).toMatchObject({ ok: true, value: { accountNo: null, aadhaar: null, membershipType: 'ordinary', nominee: null, openSavings: false, compulsoryMonthlyPaise: null } });
  });

  it('says what is wrong with each field', () => {
    const r = parseImportRow({ full_name: '', mobile: '12345', joined_on: '2027-01-01', aadhaar: '1234 5678 9012', pan: 'XYZ', account_no: 'JSV-12', email: 'nope', pin_code: '012345', gender: 'x', date_of_birth: '2015-01-01', compulsory_monthly: '-5', membership_type: 'gold' }, TODAY);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.errors).toEqual({
      full_name: 'Enter the name',
      mobile: 'A 10-digit mobile starting with 6–9',
      joined_on: "The joining date can't be in the future",
      aadhaar: "12 digits, can't start with 0 or 1",
      pan: 'Looks like ABCDE1234F',
      account_no: 'An account number looks like 100412',
      email: 'Not an email address',
      pin_code: '6 digits, not starting with 0',
      gender: 'Male, female or other',
      date_of_birth: 'Members must be 18 or older',
      compulsory_monthly: 'An amount in rupees (0 or more)',
      membership_type: 'Ordinary or nominal',
    });
  });
});
