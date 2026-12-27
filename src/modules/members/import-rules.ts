/**
 * Members CSV import (moving the society's existing register in): header names, dates and one row's checks. Pure
 * functions; the service adds the checks that need the database (duplicates, branches).
 */

export const IMPORT_COLUMNS = [
  'account_no', 'full_name', 'father_or_husband_name', 'date_of_birth', 'gender', 'mobile', 'email', 'aadhaar', 'pan', 'address', 'city', 'district', 'state', 'pin_code',
  'membership_type', 'joined_on', 'branch_code', 'nominee_name', 'nominee_relation', 'compulsory_monthly', 'open_savings',
] as const;

const ALIASES: Record<string, string> = {
  name: 'full_name', member_name: 'full_name', phone: 'mobile', mobile_no: 'mobile', mobile_number: 'mobile', admission_date: 'joined_on', date_of_admission: 'joined_on',
  joining_date: 'joined_on', joined: 'joined_on', a_c_no: 'account_no', ac_no: 'account_no', account_number: 'account_no', member_no: 'account_no', pin: 'pin_code',
  pincode: 'pin_code', dob: 'date_of_birth', birth_date: 'date_of_birth', father_name: 'father_or_husband_name', husband_name: 'father_or_husband_name',
  father_husband_name: 'father_or_husband_name', branch: 'branch_code', nominee: 'nominee_name', relation: 'nominee_relation', aadhaar_no: 'aadhaar', aadhar: 'aadhaar',
  pan_no: 'pan', monthly_deposit: 'compulsory_monthly', compulsory_deposit: 'compulsory_monthly', savings: 'open_savings', type: 'membership_type',
};

/** " Full Name " → "full_name"; "A/c No" → "account_no"; "Admission date" → "joined_on". */
export function normalizeHeader(h: string): string {
  const k = h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return ALIASES[k] ?? k;
}

/** "2026-03-15", "15/03/2026", "5-3-2026", "15.03.2026" → "2026-03-15"; anything else (or 31 Feb) → null. */
export function parseImportDate(s: string): string | null {
  const t = s.trim();
  let y: number, m: number, d: number;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (r) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t))) [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else return null;
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const back = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(back.getTime()) && back.toISOString().slice(0, 10) === iso ? iso : null;
}

export type ImportedMember = {
  accountNo: string | null;
  fullName: string;
  fatherSpouseName: string | null;
  dateOfBirth: string | null;
  gender: 'male' | 'female' | 'other' | null;
  mobile: string;
  email: string | null;
  aadhaar: string | null;
  pan: string | null;
  address: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  pinCode: string | null;
  membershipType: 'ordinary' | 'nominal';
  joinedOn: string;
  branchCode: string | null;
  nominee: { name: string; relation: 'spouse' | 'son' | 'daughter' | 'father' | 'mother' | 'sibling' | 'other' } | null;
  compulsoryMonthlyPaise: number | null;
  openSavings: boolean;
};

const RELATION: Record<string, NonNullable<ImportedMember['nominee']>['relation']> = {
  spouse: 'spouse', wife: 'spouse', husband: 'spouse', son: 'son', daughter: 'daughter', father: 'father', mother: 'mother', brother: 'sibling', sister: 'sibling', sibling: 'sibling',
};
const GENDER: Record<string, ImportedMember['gender']> = { m: 'male', male: 'male', f: 'female', female: 'female', o: 'other', other: 'other' };
const yes = (s: string) => /^(yes|y|true|1|haan)$/i.test(s.trim());

/** One CSV row (any header spelling) → a member, or the problem with each field. */
export function parseImportRow(raw: Record<string, string | undefined>, today: string): { ok: true; value: ImportedMember } | { ok: false; errors: Record<string, string> } {
  const v: Record<string, string> = {};
  for (const [k, x] of Object.entries(raw)) v[normalizeHeader(k)] = (x ?? '').trim();
  const opt = (k: string) => (v[k] ? v[k].replace(/\s+/g, ' ') : null);
  const e: Record<string, string> = {};

  const fullName = (v.full_name ?? '').replace(/\s+/g, ' ');
  if (fullName.length < 2) e.full_name = 'Enter the name';
  const mobile = (v.mobile ?? '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  if (!/^[6-9]\d{9}$/.test(mobile)) e.mobile = 'A 10-digit mobile starting with 6–9';
  const joinedOn = v.joined_on ? parseImportDate(v.joined_on) : null;
  if (!v.joined_on) e.joined_on = 'Enter the joining date';
  else if (!joinedOn) e.joined_on = 'Use a date like 15/03/2021';
  else if (joinedOn > today) e.joined_on = "The joining date can't be in the future";

  const accountNo = opt('account_no');
  if (accountNo && !/^10\d{4,}$/.test(accountNo)) e.account_no = 'An account number looks like 100412';
  const aadhaar = v.aadhaar ? v.aadhaar.replace(/\s/g, '') : null;
  if (aadhaar && !/^[2-9]\d{11}$/.test(aadhaar)) e.aadhaar = "12 digits, can't start with 0 or 1";
  const pan = v.pan ? v.pan.toUpperCase() : null;
  if (pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(pan)) e.pan = 'Looks like ABCDE1234F';
  const email = v.email ? v.email.toLowerCase() : null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) e.email = 'Not an email address';
  const pinCode = opt('pin_code');
  if (pinCode && !/^[1-9]\d{5}$/.test(pinCode)) e.pin_code = '6 digits, not starting with 0';
  const gender = v.gender ? (GENDER[v.gender.toLowerCase()] ?? undefined) : null;
  if (gender === undefined) e.gender = 'Male, female or other';
  const dateOfBirth = v.date_of_birth ? parseImportDate(v.date_of_birth) : null;
  if (v.date_of_birth && !dateOfBirth) e.date_of_birth = 'Use a date like 20/05/1990';
  else if (dateOfBirth) {
    const [y, m, d] = today.split('-').map(Number);
    const eighteen = `${y - 18}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (dateOfBirth > eighteen) e.date_of_birth = 'Members must be 18 or older';
  }
  const membership = (v.membership_type ?? '').toLowerCase();
  if (membership && membership !== 'ordinary' && membership !== 'nominal') e.membership_type = 'Ordinary or nominal';
  let compulsoryMonthlyPaise: number | null = null;
  if (v.compulsory_monthly) {
    const n = Number(v.compulsory_monthly.replace(/[₹,\s]/g, ''));
    if (!Number.isFinite(n) || n < 0) e.compulsory_monthly = 'An amount in rupees (0 or more)';
    else compulsoryMonthlyPaise = Math.round(n * 100);
  }
  const nomineeName = opt('nominee_name');

  if (Object.keys(e).length) return { ok: false, errors: e };
  return {
    ok: true,
    value: {
      accountNo,
      fullName,
      fatherSpouseName: opt('father_or_husband_name'),
      dateOfBirth,
      gender: gender ?? null,
      mobile,
      email,
      aadhaar,
      pan,
      address: opt('address'),
      city: opt('city'),
      district: opt('district'),
      state: opt('state'),
      pinCode,
      membershipType: membership === 'nominal' ? 'nominal' : 'ordinary',
      joinedOn: joinedOn!,
      branchCode: v.branch_code ? v.branch_code.toUpperCase() : null,
      nominee: nomineeName ? { name: nomineeName, relation: RELATION[(v.nominee_relation ?? '').toLowerCase()] ?? 'other' } : null,
      compulsoryMonthlyPaise,
      openSavings: yes(v.open_savings ?? ''),
    },
  };
}
