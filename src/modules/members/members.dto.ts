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

// ── Register ─────────────────────────────────────────────────────────────────────────────────
export const registerMemberSchema = z.object({
  fullName: required("Enter the member's full name", 100).describe("As printed on the applicant's Aadhaar card"),
  guardianName: required("Enter father's or spouse's name", 100),
  dateOfBirth: z.string({ error: 'Enter date of birth' }).refine(isRealDate, 'Enter date of birth').describe('YYYY-MM-DD; must be 18 or older today'),
  gender: z.enum(MEMBER_GENDERS, { error: 'Select gender' }),
  occupation: optionalText(100),
  mobile: mobile.describe('OTPs and SMS alerts go to this number'),
  email,
  aadhaar: z
    .string({ error: "Aadhaar is 12 digits and can't start with 0 or 1" })
    .transform((v) => v.replace(/\s/g, ''))
    .pipe(z.string().regex(AADHAAR, "Aadhaar is 12 digits and can't start with 0 or 1"))
    .describe('Stored encrypted; only ever shown masked'),
  pan: z.string({ error: 'PAN looks like ABCDE1234F' }).trim().toUpperCase().regex(PAN, 'PAN looks like ABCDE1234F'),
  addressLine: required('Enter the address', 200),
  locality: optionalText(100),
  city: required('Enter city / village', 100),
  state,
  pinCode,
  membershipType: z.enum(MEMBERSHIP_TYPES, { error: 'Choose a membership type' }),
  shares: z.number({ error: 'Enter number of shares' }).int('Whole shares only').min(1, 'At least 1 share').max(500, 'Up to 500 shares'),
  nomineeName: required("Enter nominee's name", 100),
  nomineeRelation: relation,
  bankAccount: accountNo.describe('For loan disbursals and deposit payouts; stored encrypted'),
  ifsc,
  bankName: optionalText(100),
  documents: z
    .object({ photo: z.uuid().optional(), signature: z.uuid().optional(), aadhaar: z.uuid().optional(), pan: z.uuid().optional() })
    .optional()
    .describe('Ids from POST /files (uploaded on this form, not attached yet): attached to the new member'),
  declaration: z.literal(true, { error: 'Confirm the declaration to continue' }).describe('"I have verified the original KYC documents and the applicant\'s details are correct"'),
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
    accounts: z.array(z.string()).describe('The compulsory-deposit and share accounts opened'),
    member: z.object({ memberNo: z.string(), fullName: z.string() }),
    postedBy: z.object({ staffNo: z.string(), fullName: z.string() }),
    branch: z.object({ name: z.string() }),
  }),
) {}

// ── List ─────────────────────────────────────────────────────────────────────────────────────
export const listQuerySchema = z.object({
  q: z.string().trim().max(60).optional().describe('Name, member ID or mobile'),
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
  depositsPaise: z.number().int().describe('Savings, compulsory, RD and FD balances (not share capital)'),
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
    fees: z.object({ admissionFeePaise: z.number().int(), shareValuePaise: z.number().int(), firstCompulsoryDepositPaise: z.number().int(), passbookFeePaise: z.number().int() }),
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
  email: z.string().nullable(),
  address: z.object({ line: z.string().nullable(), locality: z.string().nullable(), city: z.string().nullable(), state: z.string().nullable(), pinCode: z.string().nullable() }),
  membershipType: z.enum(MEMBERSHIP_TYPES),
  sharesApplied: z.number().int(),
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
  bank: z.object({ bankName: z.string().nullable(), branchName: z.string().nullable(), ifsc: z.string(), accountMasked: z.string() }).nullable(),
  nominee: z.object({ name: z.string(), relation: z.string(), dateOfBirth: z.string().nullable(), mobile: z.string().nullable(), sharePct: z.number().int() }).nullable(),
  summary: z.object({
    depositsPaise: z.number().int(),
    depositAccounts: z.number().int(),
    activeLoans: z.number().int(),
    loanOutstandingPaise: z.number().int(),
    nextEmiDate: z.string().nullable(),
    shareCapitalPaise: z.number().int(),
    shares: z.number().int(),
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
    feesCollected: z.boolean().describe('False until the Cash module posts the admission receipt'),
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
