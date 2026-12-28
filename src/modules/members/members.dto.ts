import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AADHAAR, IFSC, MOBILE, PAN, PIN_CODE } from '../../common/patterns';
import { isRealDate } from '../../common/dates';
import { requireReference } from '../accounts/accounts.dto';
import { INDIAN_STATES } from '../../common/states';
import { JOINED_FILTERS } from './members-rules';
import { KYC_METHODS, KYC_STATUSES, MEMBER_GENDERS, MEMBER_STATUSES, MEMBERSHIP_TYPES, NOMINEE_RELATIONS } from './members.schema';

/** Members & KYC shapes (PRD §5.5–5.10). Messages match `jsk-fe/src/lib/validation/member.ts`. */

const required = (message: string, max = 200) => z.string({ error: message }).trim().min(1, message).max(max, `Keep it under ${max} characters`);
const optionalText = (max = 200) =>
  z
    .string()
    .trim()
    .max(max, `Keep it under ${max} characters`)
    .nullish()
    .transform((v) => v || null);
const mobile = z.string({ error: 'Enter a valid 10-digit mobile number' }).trim().regex(MOBILE, 'Enter a valid 10-digit mobile number');
const email = z
  .string()
  .trim()
  .toLowerCase()
  .refine((v) => v === '' || z.email().safeParse(v).success, 'Enter a valid email')
  .nullish()
  .transform((v) => v || null);
const pinCode = z.string({ error: 'Enter a valid 6-digit PIN code' }).trim().regex(PIN_CODE, 'Enter a valid 6-digit PIN code');
const ifsc = z.string({ error: 'IFSC looks like SBIN0001234' }).trim().toUpperCase().regex(IFSC, 'IFSC looks like SBIN0001234');
const accountNo = z.string({ error: 'Account number is 9–18 digits' }).trim().regex(/^\d{9,18}$/, 'Account number is 9–18 digits');
const state = z.enum(INDIAN_STATES, { error: 'Select state' });
const relation = z.enum(NOMINEE_RELATIONS, { error: 'Select relation' });

// ── Register (upstream frontend Dec 2026: Figma 11-335, `validation/member.ts`) ─────────────────────
export const MARITAL_STATUSES = ['Single', 'Married', 'Widowed', 'Divorced'] as const;
export const OCCUPATIONS = ['Self-employed', 'Salaried — private', 'Salaried — government', 'Farmer', 'Daily wages', 'Homemaker', 'Retired', 'Student', 'Other'] as const;
export const INCOME_BANDS = ['Below ₹10,000', '₹10,000 – ₹25,000', '₹25,000 – ₹50,000', '₹50,000 – ₹1,00,000', 'Above ₹1,00,000'] as const;
export const EXTRA_ID_TYPES = ['Voter ID', 'Driving licence', 'Passport', 'Ration card'] as const;
export const RESIDENCE_TYPES = ['Owned', 'Rented', 'Family-owned', 'Employer-provided'] as const;
export const BANK_ACCOUNT_TYPES = ['Savings', 'Current'] as const;
export const FEE_PAYMENT_MODES = ['cash', 'upi', 'cheque'] as const;
export const MAX_NOMINEES = 4;

const optionalMobile = z
  .string()
  .trim()
  .refine((v) => v === '' || MOBILE.test(v), 'Enter a valid 10-digit mobile number')
  .nullish()
  .transform((v) => v || null);
/** Whole rupees in paise; 0 is a real answer (nothing is pre-filled on the form). */
const fee = z.number({ error: 'Enter the amount, or 0 if there is none' }).int('Whole rupees only').min(0, 'Enter the amount, or 0 if there is none').multipleOf(100, 'Whole rupees only').max(1_00_00_000_00);
const isMapsLink = (value: string) => {
  try {
    const { protocol, hostname, pathname } = new URL(value);
    if (protocol !== 'https:') return false;
    if (hostname === 'maps.app.goo.gl') return true;
    if (hostname === 'goo.gl') return pathname.startsWith('/maps');
    if (/^maps\.google\.(com|co\.in)$/.test(hostname)) return true;
    return /^(www\.)?google\.(com|co\.in)$/.test(hostname) && pathname.startsWith('/maps');
  } catch {
    return false;
  }
};
const nominee = z.object({
  name: required("Enter nominee's full name", 100),
  relation,
  dateOfBirth: z.string({ error: "Enter nominee's date of birth" }).refine(isRealDate, "Enter nominee's date of birth"),
  mobile: optionalMobile,
  share: z.number({ error: 'Enter the share' }).int('Whole numbers only').min(1, 'At least 1%').max(100, 'At most 100%'),
  guardianName: optionalText(100).describe('Needed when the nominee is under 18'),
});

export const registerMemberSchema = z
  .object({
    // 1 · Personal
    fullName: required("Enter the member's full name", 100).describe("As printed on the applicant's Aadhaar card"),
    guardianName: required("Enter father's or husband's name", 100),
    dateOfBirth: z.string({ error: 'Enter date of birth' }).refine(isRealDate, 'Enter date of birth').describe('YYYY-MM-DD; must be 18 or older today'),
    gender: z.enum(MEMBER_GENDERS, { error: 'Select gender' }),
    maritalStatus: z.enum(MARITAL_STATUSES, { error: 'Select marital status' }),
    mobile: mobile.describe('Codes and SMS alerts go to this number'),
    altMobile: optionalMobile,
    email,
    occupation: z.enum(OCCUPATIONS, { error: 'Select occupation' }),
    monthlyIncome: z.enum(INCOME_BANDS, { error: 'Select monthly income' }),
    employer: optionalText(100),
    // 2 · KYC
    aadhaar: z
      .string({ error: "Aadhaar is 12 digits and can't start with 0 or 1" })
      .transform((v) => v.replace(/\s/g, ''))
      .pipe(z.string().regex(AADHAAR, "Aadhaar is 12 digits and can't start with 0 or 1"))
      .describe('Stored encrypted; only ever shown masked'),
    noPan: z.boolean().default(false).describe('No PAN: a signed Form 60 is uploaded instead'),
    pan: z
      .string()
      .trim()
      .toUpperCase()
      .refine((v) => v === '' || PAN.test(v), 'PAN looks like ABCDE1234F')
      .nullish()
      .transform((v) => v || null)
      .describe('Optional; stored encrypted'),
    extraIdType: z.union([z.literal(''), z.enum(EXTRA_ID_TYPES)]).nullish().transform((v) => v || null),
    extraIdNumber: optionalText(40).describe('Stored encrypted'),
    // 3 · Address
    house: required('Enter house no. and building', 200),
    street: required('Enter street, locality or area', 100),
    city: required('Enter city / village', 100),
    district: required('Enter district', 100),
    state,
    pinCode,
    landmark: optionalText(100),
    residenceType: z.enum(RESIDENCE_TYPES, { error: 'Select residence type' }),
    sameAddress: z.boolean().default(true),
    currentAddress: optionalText(200),
    currentCity: optionalText(100),
    currentPinCode: optionalText(6),
    location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0), capturedAt: z.string() }).nullish().describe("GPS point at the member's home (for recovery visits)"),
    mapsLink: z
      .string()
      .trim()
      .refine((v) => v === '' || isMapsLink(v), 'Paste a Google Maps link')
      .nullish()
      .transform((v) => v || null),
    // 4 · Nominees
    nominees: z.array(nominee, { error: 'Add a nominee' }).min(1, 'Add a nominee').max(MAX_NOMINEES, `Up to ${MAX_NOMINEES} nominees`),
    // 5 · Bank (optional as a whole; complete once started)
    accountHolder: optionalText(100),
    bankAccount: optionalText(18),
    ifsc: z.string().trim().toUpperCase().nullish().transform((v) => v || null),
    accountType: z.union([z.literal(''), z.enum(BANK_ACCOUNT_TYPES)]).nullish().transform((v) => v || null),
    bankName: optionalText(100),
    upiId: z
      .string()
      .trim()
      .refine((v) => v === '' || /^[\w.-]{2,}@[a-zA-Z]{2,}$/.test(v), 'UPI ID looks like name@bank')
      .nullish()
      .transform((v) => v || null),
    // 6 · Membership
    membershipType: z.enum(MEMBERSHIP_TYPES, { error: 'Choose a membership type' }),
    admissionDate: z.string({ error: 'Enter the date of admission' }).refine(isRealDate, 'Enter the date of admission'),
    branch: z.string().trim().toUpperCase().optional().describe("Branch code (form options); the staff member's branch when left out"),
    introducer: z.string().trim().regex(/^(10\d{4,})?$/, 'Pick the member who introduced them').optional().describe('Account number of an active member who introduced them (optional: blank or left out means none)'),
    compulsoryDepositPaise: z.number({ error: 'Enter the monthly deposit' }).int().min(100, 'Enter the monthly deposit').multipleOf(100, 'Whole rupees only').describe('Compulsory deposit the member pays every month'),
    registrationFeePaise: fee,
    monthlyDepositPaise: fee,
    firstCompulsoryDepositPaise: fee,
    passbookFeePaise: fee,
    paymentMode: z.enum(FEE_PAYMENT_MODES, { error: 'Choose how the member is paying' }),
    paymentReference: z.string().trim().max(60).optional().describe('UPI reference or cheque number'),
    // Photo, signature and the six documents: ids from POST /files (uploaded on this form, not attached yet)
    documents: z
      .object({
        photo: z.uuid().optional(),
        signature: z.uuid().optional(),
        aadhaar: z.uuid().optional(),
        pan: z.uuid().optional().describe('PAN card or signed Form 60'),
        bankProof: z.uuid().optional(),
        applicationForm: z.uuid().optional(),
        addressProof: z.uuid().optional(),
        introducerDeclaration: z.uuid().optional(),
      })
      .optional(),
    // 8 · Declaration
    verifiedOriginals: z.literal(true, { error: 'Confirm this to continue' }),
    kycConsent: z.literal(true, { error: 'Confirm this to continue' }),
    acceptedByelaws: z.literal(true, { error: 'Confirm this to continue' }),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.extraIdType && !v.extraIdNumber) issue('extraIdNumber', 'Enter the ID number');
    if (!v.sameAddress) {
      if (!v.currentAddress) issue('currentAddress', 'Enter the current address');
      if (!v.currentCity) issue('currentCity', 'Enter city / village');
      if (!PIN_CODE.test(v.currentPinCode ?? '')) issue('currentPinCode', 'Enter a valid 6-digit PIN code');
    }
    const bank = !!(v.accountHolder || v.bankAccount || v.ifsc);
    if (bank) {
      if (!v.accountHolder) issue('accountHolder', "Enter the account holder's name");
      if (!/^\d{9,18}$/.test(v.bankAccount ?? '')) issue('bankAccount', 'Account number is 9–18 digits');
      if (!IFSC.test(v.ifsc ?? '')) issue('ifsc', 'IFSC looks like SBIN0001234');
      if (!v.accountType) issue('accountType', 'Select account type');
    }
    if (v.nominees.length && v.nominees.reduce((n, x) => n + (x.share || 0), 0) !== 100) issue('nominees', 'Nominee shares must add up to 100%');
    if (v.paymentMode !== 'cash' && (v.paymentReference ?? '').length < 4) issue('paymentReference', v.paymentMode === 'cheque' ? 'Enter the cheque number' : 'Enter the UPI reference');
  });
export class RegisterMemberDto extends createZodDto(registerMemberSchema) {}
export type RegisterMemberInput = z.infer<typeof registerMemberSchema>;

// ── Edit ─────────────────────────────────────────────────────────────────────────────────────
export const updateMemberSchema = z
  .object({
    mobile,
    email,
    occupation: optionalText(100),
    addressLine: required('Enter the address', 200),
    locality: optionalText(100),
    city: required('Enter city', 100),
    state,
    pinCode,
    nomineeName: required("Enter nominee's name", 100),
    nomineeRelation: relation,
    bankName: optionalText(100),
    bankBranch: optionalText(100),
    ifsc,
    newBankAccount: z
      .string()
      .trim()
      .refine((v) => v === '' || /^\d{9,18}$/.test(v), 'Account number is 9–18 digits')
      .transform((v) => v || undefined)
      .describe('Blank keeps the account on file'),
  })
  .partial()
  .extend({ reason: z.string({ error: 'Note why the details changed (kept in the audit log)' }).trim().min(5, 'Note why the details changed (kept in the audit log)').max(300, 'Keep it under 300 characters') })
  .describe('Name, date of birth, Aadhaar and PAN change only through re-KYC, not here');
export class UpdateMemberDto extends createZodDto(updateMemberSchema) {}
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;

// ── KYC and committee decision ───────────────────────────────────────────────────────────────
export class VerifyKycDto extends createZodDto(z.object({ method: z.enum(KYC_METHODS).default('in_person').describe('How the originals were checked') })) {}
export class ApproveMemberDto extends createZodDto(
  z.object({
    approvedOn: z.string({ error: 'Enter the meeting date' }).refine(isRealDate, 'Enter the meeting date').describe('Managing committee meeting date (YYYY-MM-DD)'),
    resolutionNo: required('Enter the committee resolution number', 40),
  }),
) {}
export class RejectMemberDto extends createZodDto(
  z.object({ reason: z.string({ error: 'Give a reason (at least 5 characters) for the audit log.' }).trim().min(5, 'Give a reason (at least 5 characters) for the audit log.').max(300, 'Keep it under 300 characters') }),
) {}

// ── Registration fees ─────────────────────────────────────────────────────────────────────────
export const collectFeesSchema = z
  .object({
    mode: z.enum(['cash', 'upi', 'cheque', 'neft'], { error: 'Pick how the fees are paid' }),
    reference: z.string().trim().max(60).optional(),
  })
  .superRefine((v, ctx) => requireReference(v, ctx));
export class CollectFeesDto extends createZodDto(collectFeesSchema) {}
export class FeesCollectedDto extends createZodDto(
  z.object({
    receiptNo: z.string(),
    postedAt: z.string(),
    businessDate: z.string(),
    mode: z.string(),
    reference: z.string().nullable(),
    lines: z.array(z.object({ code: z.string(), label: z.string(), amountPaise: z.number().int() })),
    totalPaise: z.number().int(),
    accounts: z.array(z.string()).describe('The compulsory-deposit and savings accounts'),
    member: z.object({ memberNo: z.string(), fullName: z.string() }),
    postedBy: z.object({ staffNo: z.string(), fullName: z.string() }),
    branch: z.object({ name: z.string() }),
  }),
) {}

// ── List ─────────────────────────────────────────────────────────────────────────────────────
export const listQuerySchema = z.object({
  q: z.string().trim().max(60).optional().describe('Name, account number or mobile'),
  status: z.enum(['all', 'needs_action', ...MEMBER_STATUSES]).default('all').describe('"all" = active, pending approval and dormant; "needs_action" = pending approval or KYC pending / re-KYC due'),
  kyc: z.enum(KYC_STATUSES).optional(),
  membership: z.enum(MEMBERSHIP_TYPES).optional(),
  joined: z.enum(JOINED_FILTERS).default('any'),
  loans: z.enum(['any', 'active', 'overdue', 'none']).default('any').describe('"none" = no active loan'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().pipe(z.union([z.literal(10), z.literal(25), z.literal(50)])).default(10),
});
export class ListMembersQueryDto extends createZodDto(listQuerySchema) {}
export type ListMembersQuery = z.infer<typeof listQuerySchema>;

// ── Responses ────────────────────────────────────────────────────────────────────────────────
const brief = z.object({ staffNo: z.string(), fullName: z.string() }).nullable();
const loanSummary = z.object({ active: z.number().int(), outstandingPaise: z.number().int(), closed: z.number().int(), overdueEmis: z.number().int(), overduePaise: z.number().int() });

const listItem = z.object({
  memberNo: z.string(),
  fullName: z.string(),
  mobile: z.string(),
  joinedOn: z.string(),
  isNew: z.boolean().describe('Joined in the last 30 days'),
  membershipType: z.enum(MEMBERSHIP_TYPES),
  kycStatus: z.enum(KYC_STATUSES),
  status: z.enum(MEMBER_STATUSES),
  branch: z.object({ id: z.uuid(), name: z.string() }),
  loans: loanSummary,
  depositsPaise: z.number().int().describe('Savings, compulsory, RD and FD balances'),
});
export class MemberListDto extends createZodDto(z.object({ items: z.array(listItem), page: z.number().int(), pageSize: z.number().int(), total: z.number().int() })) {}
export class MemberStatsDto extends createZodDto(
  z.object({
    all: z.number().int(),
    joinedThisMonth: z.number().int(),
    active: z.number().int(),
    activePct: z.number(),
    needsAction: z.number().int().describe('Pending approval, KYC pending or re-KYC due'),
    dormant: z.number().int(),
  }),
) {}

const option = z.object({ value: z.string(), label: z.string() });
export class MemberFormOptionsDto extends createZodDto(
  z.object({
    nextMemberNo: z.string(),
    states: z.array(z.string()),
    relations: z.array(option),
    membershipTypes: z.array(option.extend({ description: z.string() })),
    branches: z.array(z.object({ code: z.string(), name: z.string() })),
    fees: z.object({ registrationFeePaise: z.number().int(), monthlyDepositPaise: z.number().int(), firstCompulsoryDepositPaise: z.number().int(), passbookFeePaise: z.number().int() }).describe("The society's usual charges (not pre-filled on the form)"),
  }),
) {}

export const profileSchema = z.object({
  id: z.uuid(),
  memberNo: z.string(),
  photoUrl: z.string().nullable().describe('The current passport photo (GET it), or null'),
  fullName: z.string(),
  guardianName: z.string().nullable(),
  dateOfBirth: z.string().nullable(),
  age: z.number().int().nullable(),
  gender: z.string().nullable(),
  maritalStatus: z.string().nullable(),
  occupation: z.string().nullable(),
  mobile: z.string(),
  altMobile: z.string().nullable(),
  email: z.string().nullable(),
  monthlyIncome: z.string().nullable(),
  employer: z.string().nullable(),
  address: z.object({ line: z.string().nullable(), locality: z.string().nullable(), city: z.string().nullable(), district: z.string().nullable(), state: z.string().nullable(), pinCode: z.string().nullable(), landmark: z.string().nullable() }),
  residenceType: z.string().nullable(),
  currentAddress: z.object({ line: z.string().nullable(), city: z.string().nullable(), pinCode: z.string().nullable() }).nullable().describe('null = same as the address above'),
  homeLocation: z.object({ lat: z.number().nullable(), lng: z.number().nullable(), accuracyM: z.number().nullable(), capturedAt: z.string().nullable(), mapsLink: z.string().nullable() }).nullable(),
  extraId: z.object({ type: z.string(), masked: z.string() }).nullable(),
  form60: z.boolean(),
  upiId: z.string().nullable(),
  introducer: z.object({ memberNo: z.string(), fullName: z.string() }).nullable(),
  compulsoryDepositPaise: z.number().int().nullable(),
  registrationFees: z.object({ registrationFeePaise: z.number().int(), monthlyDepositPaise: z.number().int(), firstCompulsoryDepositPaise: z.number().int(), passbookFeePaise: z.number().int() }).nullable().describe('As typed at registration'),
  membershipType: z.enum(MEMBERSHIP_TYPES),
  status: z.enum(MEMBER_STATUSES),
  joinedOn: z.string(),
  isNew: z.boolean(),
  branch: z.object({ id: z.uuid(), name: z.string() }),
  registeredBy: brief,
  kyc: z.object({ status: z.enum(KYC_STATUSES), method: z.string().nullable(), verifiedAt: z.string().nullable(), verifiedBy: brief, aadhaarMasked: z.string().nullable(), panMasked: z.string().nullable() }),
  approval: z.object({ approvedOn: z.string(), resolutionNo: z.string().nullable(), approvedBy: brief }).nullable(),
  rejection: z.object({ rejectedOn: z.string(), reason: z.string().nullable() }).nullable(),
  deactivatedOn: z.string().nullable(),
  feesReceiptNo: z.string().nullable().describe('Receipt of the registration fees, once collected'),
  bank: z.object({ bankName: z.string().nullable(), branchName: z.string().nullable(), accountHolder: z.string().nullable(), accountType: z.string().nullable(), ifsc: z.string(), accountMasked: z.string() }).nullable(),
  nominee: z.object({ name: z.string(), relation: z.string(), dateOfBirth: z.string().nullable(), mobile: z.string().nullable(), sharePct: z.number().int() }).nullable().describe('The first nominee'),
  nominees: z.array(z.object({ name: z.string(), relation: z.string(), dateOfBirth: z.string().nullable(), mobile: z.string().nullable(), sharePct: z.number().int(), guardianName: z.string().nullable() })),
  summary: z.object({
    depositsPaise: z.number().int(),
    depositAccounts: z.number().int(),
    activeLoans: z.number().int(),
    loanOutstandingPaise: z.number().int(),
    nextEmiDate: z.string().nullable(),
    guaranteeingPaise: z.number().int(),
    guaranteeingLoans: z.number().int(),
  }),
  accounts: z.array(
    z.object({ accountNo: z.string(), product: z.string(), status: z.string(), balancePaise: z.number().int(), blockedPaise: z.number().int(), heldPaise: z.number().int().describe('Withdrawals waiting for a countersign'), rateBp: z.number().int(), openedOn: z.string() }),
  ),
  loans: z.array(
    z.object({
      loanNo: z.string(),
      scheme: z.string(),
      status: z.string(),
      principalPaise: z.number().int(),
      outstandingPaise: z.number().int(),
      emiPaise: z.number().int(),
      tenureMonths: z.number().int(),
      emisPaid: z.number().int(),
      nextDueOn: z.string().nullable(),
      overdueEmis: z.number().int(),
      appliedOn: z.string(),
      issuedOn: z.string().nullable(),
    }),
  ),
  guarantees: z.array(z.object({ loanNo: z.string(), borrower: z.object({ memberNo: z.string(), fullName: z.string() }), blockedPaise: z.number().int(), guaranteeStatus: z.string(), loanStatus: z.string() })),
});
export class MemberProfileDto extends createZodDto(profileSchema) {}

export class RegisteredMemberDto extends createZodDto(
  z.object({
    member: profileSchema,
    fees: z.object({ lines: z.array(z.object({ code: z.string(), label: z.string(), amountPaise: z.number().int() })), totalPaise: z.number().int() }),
    feesCollected: z.boolean().describe('True when the fees were taken with the registration (false: collect them at the counter)'),
    receipt: z
      .object({ receiptNo: z.string(), postedAt: z.string(), mode: z.string(), reference: z.string().nullable(), accounts: z.array(z.string()), lines: z.array(z.object({ code: z.string(), label: z.string(), amountPaise: z.number().int() })), totalPaise: z.number().int() })
      .nullable(),
  }),
) {}

export class MemberChangesDto extends createZodDto(
  z.object({
    items: z.array(z.object({ field: z.string(), label: z.string(), oldValue: z.string().nullable(), newValue: z.string().nullable(), reason: z.string(), changedBy: brief, changedAt: z.string() })),
  }),
) {}
export class MemberActivityDto extends createZodDto(z.object({ items: z.array(z.object({ action: z.string(), title: z.string(), at: z.string(), by: z.string().nullable() })) })) {}

const check = z.object({ code: z.string(), ok: z.boolean(), title: z.string(), detail: z.string() });
export class DeactivationChecksDto extends createZodDto(
  z.object({
    checks: z.array(check),
    warnings: z.array(z.object({ code: z.string(), title: z.string(), detail: z.string() })),
    clear: z.number().int(),
    total: z.number().int(),
    allClear: z.boolean(),
  }),
) {}
