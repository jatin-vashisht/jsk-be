import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AADHAAR, MOBILE, PAN, USERNAME } from '../../common/patterns';
import { PERMISSION_ACTIONS, PERMISSION_MODULES, ROLES } from '../access/permissions';
import { LOGIN_HOURS_PRESETS } from './staff-rules';
import { EMPLOYMENT_TYPES, GENDERS } from './staff.schema';

/** Roles that can be given on Add staff (there is exactly one super admin). */
export const ASSIGNABLE_ROLES = ['BRANCH_MANAGER', 'CASHIER', 'ACCOUNTANT', 'LOAN_OFFICER', 'RECOVERY_AGENT', 'DATA_ENTRY'] as const;

const actions = z.object(Object.fromEntries(PERMISSION_ACTIONS.map((a) => [a, z.boolean()])) as Record<(typeof PERMISSION_ACTIONS)[number], z.ZodBoolean>);
export const matrixSchema = z.object(Object.fromEntries(PERMISSION_MODULES.map((m) => [m.key, actions])) as Record<(typeof PERMISSION_MODULES)[number]['key'], typeof actions>);
const limitCounts = z.object({ deposits: z.boolean(), withdrawals: z.boolean(), emis: z.boolean(), fees: z.boolean(), transfers: z.boolean() });
const date = (msg: string) => z.iso.date({ error: msg });

/** Fields shared by create and edit, with the frontend's messages (jsk-fe/src/lib/validation/staff.ts). */
const fields = {
  fullName: z.string({ error: 'Enter the full name as on Aadhaar' }).trim().min(3, 'Enter the full name as on Aadhaar').max(100),
  fatherName: z.string({ error: "Enter the father's name" }).trim().min(3, "Enter the father's name").max(100),
  dateOfBirth: date('Enter the date of birth'),
  gender: z.enum(GENDERS, { error: 'Select gender' }),
  mobile: z.string({ error: 'Enter a 10-digit mobile starting with 6–9' }).regex(MOBILE, 'Enter a 10-digit mobile starting with 6–9'),
  email: z.string({ error: 'Enter the email (sign-in codes are sent here)' }).trim().toLowerCase().pipe(z.email('Enter a valid email')),
  aadhaar: z.string({ error: "Aadhaar is 12 digits and can't start with 0 or 1" }).regex(AADHAAR, "Aadhaar is 12 digits and can't start with 0 or 1"),
  pan: z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => v === '' || PAN.test(v), 'PAN looks like ABCDE1234F')
    .transform((v) => v || null)
    .optional(),
  address: z.string({ error: 'Enter the full address' }).trim().min(10, 'Enter the full address').max(300),
  role: z.enum(ASSIGNABLE_ROLES, { error: 'Choose a role' }),
  branchId: z.uuid({ error: 'Select the branch' }),
  reportsToStaffId: z.uuid({ error: 'Select who they report to' }),
  joiningDate: date('Enter the date of joining'),
  employmentType: z.enum(EMPLOYMENT_TYPES, { error: 'Select the employment type' }),
  loginHours: z.enum(LOGIN_HOURS_PRESETS, { error: 'Select the allowed login hours' }),
  officeNetworkOnly: z.boolean(),
  permissions: matrixSchema.describe('The Permissions grid; omitted = the role defaults'),
  dailyLimitPaise: z.number({ error: 'Set a suggested daily limit' }).int().min(0).max(100_000_000_00),
  maxSinglePaise: z.number().int().min(0).max(100_000_000_00),
  limitCounts,
  canRequestMore: z.boolean(),
  counterLabel: z.string().trim().max(20).nullable(),
};

/** Cash roles need a limit, and the largest single entry can't exceed it (Data Entry posts no cash). */
function limitRules(v: { role?: string; dailyLimitPaise?: number; maxSinglePaise?: number }, ctx: z.RefinementCtx) {
  if (v.role === 'DATA_ENTRY' || v.dailyLimitPaise === undefined) return;
  if (v.dailyLimitPaise <= 0) ctx.addIssue({ code: 'custom', path: ['dailyLimitPaise'], message: 'Set a suggested daily limit' });
  else if ((v.maxSinglePaise ?? 0) > v.dailyLimitPaise) ctx.addIssue({ code: 'custom', path: ['maxSinglePaise'], message: "Can't be more than the daily limit" });
}

export const createStaffSchema = z
  .object({
    ...fields,
    username: z.string({ error: '3–20 lowercase letters, digits, dot or underscore' }).regex(USERNAME, '3–20 lowercase letters, digits, dot or underscore'),
    officeNetworkOnly: fields.officeNetworkOnly.default(false),
    permissions: fields.permissions.optional(),
    maxSinglePaise: fields.maxSinglePaise.default(0),
    limitCounts: limitCounts.default({ deposits: true, withdrawals: true, emis: true, fees: true, transfers: false }),
    canRequestMore: fields.canRequestMore.default(true),
    counterLabel: fields.counterLabel.optional(),
    draftId: z.uuid().optional().describe('Finishing a saved draft deletes it'),
    documents: z
      .object({ photo: z.uuid().optional(), aadhaar: z.uuid().optional(), pan: z.uuid().optional() })
      .optional()
      .describe('Ids from POST /files uploaded on this form (staff photo, Aadhaar and PAN copies)'),
  })
  .superRefine(limitRules);
export class CreateStaffDto extends createZodDto(createStaffSchema) {}
export type CreateStaffInput = z.infer<typeof createStaffSchema>;

export const updateStaffSchema = z
  .object({ ...fields, aadhaar: fields.aadhaar.describe('Only when it changes (re-KYC)') })
  .partial()
  .superRefine(limitRules);
export class UpdateStaffDto extends createZodDto(updateStaffSchema) {}
export type UpdateStaffInput = z.infer<typeof updateStaffSchema>;

export class ListStaffQueryDto extends createZodDto(
  z.object({
    tab: z.enum(['all', 'active', 'disabled']).default('all'),
    role: z.enum(ROLES.map((r) => r.code) as [string, ...string[]]).optional(),
    branchId: z.uuid().optional(),
    q: z.string().trim().max(60).optional().describe('Name, staff ID or username'),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.enum(['10', '25', '50']).default('25').transform(Number),
  }),
) {}

export class DisableStaffDto extends createZodDto(z.object({ reason: z.string({ error: 'Give a reason' }).trim().min(3, 'Give a reason').max(200) })) {}
export class DraftDto extends createZodDto(z.object({ data: z.record(z.string(), z.unknown()) })) {}
export class StaffTransactionsQueryDto extends createZodDto(z.object({ date: z.iso.date().optional().describe('Defaults to today') })) {}
export class LoginActivityQueryDto extends createZodDto(z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) })) {}

// ── Responses ──────────────────────────────────────────────────────────────────────────────────
const ref = z.object({ id: z.uuid(), name: z.string() });
const role = z.object({ code: z.string(), name: z.string() });
export const staffProfileSchema = z.object({
  id: z.uuid(),
  staffNo: z.string(),
  username: z.string(),
  fullName: z.string(),
  fatherName: z.string().nullable(),
  dateOfBirth: z.string().nullable(),
  gender: z.string().nullable(),
  mobile: z.string(),
  email: z.string(),
  aadhaarMasked: z.string().nullable().describe('XXXX XXXX 1234; the full number is never returned'),
  pan: z.string().nullable(),
  address: z.string().nullable(),
  role,
  branch: ref,
  reportsTo: z.object({ id: z.uuid(), staffNo: z.string(), fullName: z.string() }).nullable(),
  joiningDate: z.string().nullable(),
  employmentType: z.string().nullable(),
  status: z.enum(['draft', 'active', 'disabled']),
  disabledAt: z.string().nullable(),
  disabledReason: z.string().nullable(),
  loginHours: z.object({ value: z.string(), label: z.string() }).nullable(),
  officeNetworkOnly: z.boolean(),
  twoStepLogin: z.literal(true),
  counterLabel: z.string().nullable(),
  nameOnReceipts: z.string().nullable(),
  permissions: matrixSchema,
  capabilities: z.array(z.string()),
  overrides: z.array(z.object({ permissionKey: z.string(), effect: z.enum(['grant', 'revoke']) })),
  limitProfile: z.object({ suggestedDailyPaise: z.number().int(), maxSinglePaise: z.number().int(), counts: limitCounts.nullable(), canRequestMore: z.boolean() }),
  security: z.object({ mustChangePassword: z.boolean(), passwordChangedAt: z.string().nullable(), lockedUntil: z.string().nullable(), lastSignInAt: z.string().nullable() }),
  createdAt: z.string(),
});
export class StaffProfileDto extends createZodDto(staffProfileSchema) {}

export class StaffCreatedDto extends createZodDto(
  z.object({ staff: staffProfileSchema, temporaryPassword: z.string().describe('Shown once; also emailed'), sentTo: z.string(), emailSent: z.boolean() }),
) {}
export class PasswordResetDto extends createZodDto(z.object({ temporaryPassword: z.string(), sentTo: z.string(), emailSent: z.boolean(), expiresAt: z.string() })) {}

export class StaffListDto extends createZodDto(
  z.object({
    items: z.array(
      z.object({
        id: z.uuid(),
        staffNo: z.string(),
        username: z.string(),
        fullName: z.string(),
        role,
        branch: ref,
        status: z.string(),
        mobile: z.string(),
        counterLabel: z.string().nullable(),
        lastSignInAt: z.string().nullable(),
        signedInToday: z.boolean(),
      }),
    ),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  }),
) {}

export class StaffStatsDto extends createZodDto(
  z.object({
    total: z.number().int(),
    active: z.number().int(),
    disabled: z.number().int(),
    drafts: z.number().int(),
    seats: z.object({ used: z.number().int(), limit: z.number().int() }),
    signedInToday: z.object({ count: z.number().int(), firstAt: z.string().nullable(), firstBy: z.string().nullable() }),
  }),
) {}

export class StaffFormOptionsDto extends createZodDto(
  z.object({
    nextStaffNo: z.string(),
    seats: z.object({ used: z.number().int(), limit: z.number().int() }),
    roles: z.array(z.object({ code: z.string(), name: z.string(), description: z.string(), permissions: matrixSchema, defaultLimit: z.object({ dailyPaise: z.number().int(), maxSinglePaise: z.number().int() }) })),
    branches: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string(), kind: z.string() })),
    reportsTo: z.array(z.object({ id: z.uuid(), staffNo: z.string(), fullName: z.string(), role })),
    loginHours: z.array(z.object({ value: z.string(), label: z.string() })),
    employmentTypes: z.array(z.string()),
    defaultLimitCounts: limitCounts,
  }),
) {}

export class LoginActivityDto extends createZodDto(
  z.object({
    items: z.array(
      z.object({
        sessionId: z.uuid(),
        startedAt: z.string(),
        lastSeenAt: z.string(),
        endedAt: z.string().nullable(),
        endReason: z.string().nullable(),
        active: z.boolean(),
        ip: z.string().nullable(),
        device: z.object({ browser: z.string().nullable(), os: z.string().nullable(), label: z.string() }),
      }),
    ),
  }),
) {}

export class StaffTransactionsDto extends createZodDto(
  z.object({
    date: z.string(),
    totals: z.object({ inPaise: z.number().int(), outPaise: z.number().int(), entries: z.number().int() }),
    items: z.array(
      z.object({
        txnNo: z.string(),
        at: z.string(),
        member: z.object({ memberNo: z.string(), name: z.string() }).nullable(),
        typeLabel: z.string(),
        signedAmountPaise: z.number().int(),
        receiptNo: z.string().nullable(),
        status: z.string(),
        statusLabel: z.string(),
      }),
    ),
  }),
) {}

export class DraftSavedDto extends createZodDto(z.object({ id: z.uuid(), updatedAt: z.string() })) {}
export class DraftDetailDto extends createZodDto(z.object({ id: z.uuid(), data: z.record(z.string(), z.unknown()), updatedAt: z.string() })) {}
export class DraftListDto extends createZodDto(
  z.object({ items: z.array(z.object({ id: z.uuid(), fullName: z.string().nullable(), role: z.string().nullable(), updatedAt: z.string(), createdBy: z.string() })) }),
) {}
