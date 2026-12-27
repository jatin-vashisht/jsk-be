import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { rupees } from '../../common/money';
import { ASSIGNABLE_ROLES } from '../staff/staff.dto';
import {
  BRANCH_KINDS,
  DEPOSIT_PRODUCTS,
  INACTIVITY_MINUTES,
  LIMIT_RESET_TIMES,
  TOP_UP_BY,
  TOP_UP_PREPARE_TIMES,
  WARN_AT_PERCENTS,
  WITHDRAWAL_APPROVAL_ABOVE_PAISE,
} from './settings.schema';

/** Request and response shapes for Settings (PRD §5.33). Messages match the frontend screens. */

/** An amount in paise: whole rupees, within a range. */
function money(min: number, max: number, minMessage = min === 0 ? "Can't be negative" : `At least ${rupees(min)}`) {
  return z
    .number({ error: 'Enter an amount' })
    .int('Whole rupees only')
    .multipleOf(100, 'Whole rupees only')
    .min(min, minMessage)
    .max(max, `Up to ${rupees(max)}`)
    .describe('paise');
}
const oneOfNumbers = (values: readonly number[], message: string) => z.number({ error: message }).refine((v) => values.includes(v), message);
const blankToNull = (v: unknown) => (typeof v === 'string' ? v.trim() : v) || null;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

// ── Society settings ─────────────────────────────────────────────────────────────────────────
const profileSection = z.object({
  registrationNo: z.string({ error: 'Enter the registration number' }).trim().min(1, 'Enter the registration number').max(60, 'Keep it under 60 characters'),
  headOffice: z.string({ error: 'Enter the head office' }).trim().min(1, 'Enter the head office').max(100, 'Keep it under 100 characters'),
  officePhone: z.preprocess(
    (v) => (typeof v === 'string' ? v.replace(/[\s-]/g, '') : v) || null,
    z.string().regex(/^[1-9]\d{9}$/, 'Enter a 10-digit phone number (landline with STD code, or mobile)').nullable(),
  ),
  officeEmail: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v) || null, z.email('Enter a valid email').nullable()),
  address: z.string({ error: 'Enter the registered office address' }).trim().min(10, 'Enter the registered office address').max(300, 'Keep it under 300 characters'),
});

const loanRate = z.number({ error: 'Enter a rate between 0.01% and 24%' }).int('Enter a rate between 0.01% and 24%').min(1, 'Enter a rate between 0.01% and 24%').max(2400, 'Enter a rate between 0.01% and 24%');
const depositRate = z.number({ error: 'Enter a rate between 0% and 15%' }).int('Enter a rate between 0% and 15%').min(0, 'Enter a rate between 0% and 15%').max(1500, 'Enter a rate between 0% and 15%');

/** Flags a code that appears twice in a list (`<list>.<i>.<field>`). */
function noRepeats<T>(key: (item: T) => string, field: string, message: string) {
  return (items: T[], ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    items.forEach((item, i) => {
      const k = key(item);
      if (seen.has(k)) ctx.addIssue({ code: 'custom', path: [i, field], message });
      seen.add(k);
    });
  };
}

const feesSection = z.object({
  admissionFeePaise: money(0, 10_000_00),
  shareValuePaise: money(1_00, 10_000_00, 'A share must be worth at least ₹1'),
  firstCompulsoryDepositPaise: money(0, 1_00_000_00),
  passbookFeePaise: money(0, 10_000_00),
  loanProcessingFeeBp: z.number({ error: 'Enter a percentage' }).int().min(0, "Can't be negative").max(1000, 'Up to 10%').describe('basis points (100 = 1%)'),
  loanProcessingMinPaise: money(0, 10_000_00),
  lateFeeBp: z.number({ error: 'Enter a percentage' }).int().min(0, "Can't be negative").max(500, 'Up to 5% of the EMI').describe('basis points of the whole EMI (25 = 0.25%), charged once on an EMI paid after the grace window'),
  lateFeeGraceDays: z.number({ error: 'Enter the number of days' }).int('Whole days only').min(0, "Can't be negative").max(60, 'Up to 60 days').describe('an EMI paid within this many days of its due date has no late fee'),
});

const memberNotificationsSection = z.object({
  smsAfterTransaction: z.boolean().describe('SMS the member after every transaction (needs the SMS provider)'),
  emiReminder: z.boolean(),
  emiReminderDaysBefore: z.number().int().min(1, 'Between 1 and 15 days').max(15, 'Between 1 and 15 days'),
  guarantorAlert: z.boolean(),
  guarantorAlertDaysOverdue: z.number().int().min(1, 'Between 1 and 90 days').max(90, 'Between 1 and 90 days'),
  branchCashSummary: z.boolean().describe('Daily cash summary email to the branch manager'),
  branchCashSummaryAt: z.string().regex(TIME, 'Use a time like 18:00'),
});

const securitySection = z.object({
  inactivityMinutes: oneOfNumbers(INACTIVITY_MINUTES, 'Pick 15, 30 or 60 minutes'),
  withdrawalApprovalAbovePaise: oneOfNumbers(WITHDRAWAL_APPROVAL_ABOVE_PAISE, 'Pick ₹20,000, ₹50,000 or ₹1,00,000'),
  otpEveryLogin: z.boolean().refine((v) => v, 'Two-step login is required for every staff account'),
});

const targetsSection = z.object({
  collectionTargetBp: z.number().int().min(5000, 'Between 50% and 100%').max(10000, 'Between 50% and 100%').describe('basis points (9500 = 95%)'),
});

export const updateSocietySchema = z.object({
  profile: profileSection.optional().describe('The registered name is not editable (needs the Registrar)'),
  loanSchemes: z
    .array(z.object({ code: z.string().trim().toUpperCase(), rateBp: loanRate.optional(), maxAmountPaise: money(5_000_00, 1_00_00_000_00).optional() }))
    .superRefine(noRepeats((s) => s.code, 'code', 'This scheme is listed twice'))
    .optional()
    .describe('Only the schemes and fields that change'),
  depositSchemes: z
    .array(z.object({ code: z.string().trim().toUpperCase(), rateBp: depositRate }))
    .superRefine(noRepeats((s) => s.code, 'code', 'This scheme is listed twice'))
    .optional(),
  fees: feesSection.optional(),
  memberNotifications: memberNotificationsSection.optional(),
  security: securitySection.optional(),
  targets: targetsSection.optional(),
});
export class UpdateSocietyDto extends createZodDto(updateSocietySchema) {}
export type UpdateSocietyInput = z.infer<typeof updateSocietySchema>;

const updatedBy = z.object({ staffNo: z.string(), fullName: z.string() }).nullable();

export class SocietySettingsDto extends createZodDto(
  z.object({
    profile: z.object({
      registeredName: z.string(),
      registrationNo: z.string().nullable(),
      headOffice: z.string(),
      officePhone: z.string().nullable(),
      officeEmail: z.string().nullable(),
      address: z.string().nullable(),
    }),
    loanSchemes: z.array(z.object({ code: z.string(), name: z.string(), rateBp: z.number().int(), maxAmountPaise: z.number().int() })),
    depositSchemes: z.array(z.object({ code: z.string(), name: z.string(), product: z.enum(DEPOSIT_PRODUCTS), rateBp: z.number().int() })),
    fees: z.object({
      admissionFeePaise: z.number().int(),
      shareValuePaise: z.number().int(),
      firstCompulsoryDepositPaise: z.number().int(),
      passbookFeePaise: z.number().int(),
      loanProcessingFeeBp: z.number().int(),
      loanProcessingMinPaise: z.number().int(),
      lateFeeBp: z.number().int(),
      lateFeeGraceDays: z.number().int(),
    }),
    memberNotifications: z.object({
      smsAfterTransaction: z.boolean(),
      emiReminder: z.boolean(),
      emiReminderDaysBefore: z.number().int(),
      guarantorAlert: z.boolean(),
      guarantorAlertDaysOverdue: z.number().int(),
      branchCashSummary: z.boolean(),
      branchCashSummaryAt: z.string(),
    }),
    security: z.object({ inactivityMinutes: z.number().int(), withdrawalApprovalAbovePaise: z.number().int(), otpEveryLogin: z.literal(true) }),
    targets: z.object({ collectionTargetBp: z.number().int() }),
    options: z.object({ inactivityMinutes: z.array(z.number().int()), withdrawalApprovalAbovePaise: z.array(z.number().int()) }),
    updatedAt: z.string().describe('ISO time of the last change'),
    updatedBy,
  }),
) {}

// ── Daily limit rules ────────────────────────────────────────────────────────────────────────
export const LIMIT_ROLES = ASSIGNABLE_ROLES;

const countsSchema = z.object({ deposits: z.boolean(), withdrawals: z.boolean(), emis: z.boolean(), loanPayouts: z.boolean(), fees: z.boolean(), transfers: z.boolean() });

export const updateLimitRulesSchema = z.object({
  enforce: z.boolean().optional(),
  resetAt: z.enum(LIMIT_RESET_TIMES, { error: 'Pick 11:59 PM, 9:00 PM or 6:00 AM' }).optional(),
  maxTopUpPaise: money(10_000_00, 10_00_000_00).optional().describe('Maximum top-up per staff member per day'),
  carryForward: z.boolean().optional(),
  counts: countsSchema.partial().optional().describe('Which cash entries count against the daily limit (only the ones that change)'),
  topUpBy: z.enum(TOP_UP_BY, { error: 'Pick who can top up' }).optional(),
  bmTopUpCapPaise: money(10_000_00, 10_00_000_00).optional(),
  requireOtp: z.boolean().optional(),
  allowRequests: z.boolean().optional(),
  warnAtPercent: oneOfNumbers(WARN_AT_PERCENTS, 'Pick 75%, 80%, 90% or 95%').optional(),
  prepareAt: z.enum(TOP_UP_PREPARE_TIMES, { error: 'Pick 8:30, 9:00 or 9:30 AM' }).optional(),
  cashPayoutCapPaise: money(0, 2_00_000_00).optional(),
  roleDefaults: z
    .array(z.object({ role: z.enum(LIMIT_ROLES, { error: 'Pick a staff role' }), dailyLimitPaise: money(0, 10_00_000_00), maxSinglePaise: money(0, 10_00_000_00) }))
    .superRefine(noRepeats((r) => r.role, 'role', 'This role is listed twice'))
    .optional(),
});
export class UpdateLimitRulesDto extends createZodDto(updateLimitRulesSchema) {}
export type UpdateLimitRulesInput = z.infer<typeof updateLimitRulesSchema>;

const option = z.object({ value: z.string(), label: z.string() });
export class LimitRulesDto extends createZodDto(
  z.object({
    enforce: z.boolean(),
    resetAt: z.enum(LIMIT_RESET_TIMES),
    maxTopUpPaise: z.number().int(),
    carryForward: z.boolean(),
    counts: countsSchema,
    topUpBy: z.enum(TOP_UP_BY),
    bmTopUpCapPaise: z.number().int(),
    requireOtp: z.boolean(),
    allowRequests: z.boolean(),
    warnAtPercent: z.number().int(),
    prepareAt: z.enum(TOP_UP_PREPARE_TIMES),
    cashPayoutCapPaise: z.number().int(),
    roleDefaults: z.array(
      z.object({
        role: z.object({ code: z.string(), name: z.string() }),
        activeStaff: z.number().int(),
        handlesCash: z.boolean(),
        dailyLimitPaise: z.number().int(),
        maxSinglePaise: z.number().int(),
      }),
    ),
    options: z.object({ resetAt: z.array(option), prepareAt: z.array(option), warnAtPercent: z.array(z.number().int()), topUpBy: z.array(option) }),
    appliesFrom: z.string().describe("Changes apply from tomorrow's top-up (YYYY-MM-DD)"),
    updatedAt: z.string(),
    updatedBy,
  }),
) {}

// ── Branches ─────────────────────────────────────────────────────────────────────────────────
const branchFields = {
  name: z.string({ error: 'Enter the branch name' }).trim().min(3, 'Enter the branch name').max(60, 'Keep it under 60 characters'),
  kind: z.enum(BRANCH_KINDS, { error: 'Pick office or field zone' }),
  address: z.preprocess(blankToNull, z.string().max(300, 'Keep it under 300 characters').nullable()),
};

export class CreateBranchDto extends createZodDto(
  z.object({
    code: z
      .string({ error: '2–10 letters or digits' })
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{2,10}$/, '2–10 letters or digits')
      .describe('Short code used on reports; can’t be changed later'),
    ...branchFields,
    address: branchFields.address.optional(),
  }),
) {}

export const updateBranchSchema = z.object({ ...branchFields, active: z.boolean() }).partial();
export class UpdateBranchDto extends createZodDto(updateBranchSchema) {}
export type UpdateBranchInput = z.infer<typeof updateBranchSchema>;

const branchSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(BRANCH_KINDS),
  address: z.string().nullable(),
  active: z.boolean(),
  staffCount: z.number().int().describe('Active and disabled staff members based here'),
});
export class BranchDto extends createZodDto(branchSchema) {}
export class BranchListDto extends createZodDto(z.object({ branches: z.array(branchSchema) })) {}
