import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/** Daily work limits (PRD §5.32 Daily Top-up, §6.6). Money in paise. */

export const topUpSchema = z.object({
  items: z
    .array(
      z.object({
        staffNo: z.string({ error: 'Which staff member?' }).trim().toUpperCase().min(1, 'Which staff member?'),
        amountPaise: z.number({ error: 'Enter the amount to add' }).int('Whole rupees only').multipleOf(100, 'Whole rupees only').min(1_000_00, 'Add at least ₹1,000').describe('paise'),
      }),
    )
    .min(1, 'Add an amount for at least one person')
    .max(100),
  reason: z.string({ error: 'Say why — it goes in the audit log' }).trim().min(5, 'Say why — it goes in the audit log').max(200, 'Keep it under 200 characters'),
  source: z.enum(['manual', 'copy_yesterday']).optional().describe('"copy_yesterday" when the amounts came from Copy yesterday\'s limits'),
  requestId: z.uuid().optional().describe('Approving an extra-limit request (any amount)'),
  challengeId: z.uuid().optional().describe('POST /approvals/challenges {action: "limits.topup", recordId: the batch} — needed unless Settings turned the OTP off'),
  otp: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code').optional(),
});
export class TopUpDto extends createZodDto(topUpSchema) {}

export class LimitRequestDto extends createZodDto(
  z.object({
    amountPaise: z.number({ error: 'Enter the amount' }).int('Whole rupees only').multipleOf(100, 'Whole rupees only').min(5_000_00, 'Ask for at least ₹5,000').describe('paise'),
    message: z.string({ error: 'Tell the super admin why (at least 10 characters)' }).trim().min(10, 'Tell the super admin why (at least 10 characters)').max(300, 'Keep it under 300 characters'),
  }),
) {}

export class DeclineRequestDto extends createZodDto(z.object({ note: z.string().trim().max(200, 'Keep it under 200 characters').optional() })) {}

export class HistoryQueryDto extends createZodDto(z.object({ days: z.coerce.number().int().min(1).max(31).default(7).describe('Calendar days back, today included') })) {}

const money = z.number().int();
const person = z.object({ staffNo: z.string(), fullName: z.string(), role: z.string(), branch: z.string() });
const status = z.enum(['not_topped_up', 'on_duty', 'almost_used', 'exhausted']);
const request = z.object({ id: z.uuid(), amountPaise: money, message: z.string(), status: z.enum(['pending', 'approved', 'declined']), at: z.string() });

export class LimitsTodayDto extends createZodDto(
  z.object({
    date: z.string(),
    rules: z.object({
      enforce: z.boolean(),
      resetAt: z.string(),
      maxTopUpPaise: money,
      requireOtp: z.boolean(),
      allowRequests: z.boolean(),
      warnAtPercent: z.number().int(),
      topUpBy: z.string(),
      bmTopUpCapPaise: money,
    }),
    totals: z.object({
      allottedPaise: money,
      staff: z.number().int(),
      topUps: z.number().int(),
      usedPaise: money,
      leftPaise: money,
      pending: z.object({ count: z.number().int(), paise: money, oldestAt: z.string().nullable() }),
    }),
    yesterday: z.object({ date: z.string().nullable().describe('The last earlier day with limits'), allottedPaise: money, usedPaise: money }),
    staff: z.array(
      person.extend({
        status,
        yesterday: z.object({ limitPaise: money, usedPaise: money }).nullable(),
        today: z.object({ limitPaise: money, usedPaise: money, leftPaise: money, topUps: z.number().int() }),
        maxSinglePaise: money.nullable(),
        suggestedLimitPaise: money,
        pendingRequest: z.object({ id: z.uuid(), amountPaise: money }).nullable(),
      }),
    ),
    requests: z.array(request.extend({ staff: person, limitPaise: money, usedPaise: money })),
    log: z.array(
      z.object({
        kind: z.enum(['topup', 'request']),
        id: z.uuid(),
        at: z.string(),
        staff: person,
        amountPaise: money,
        reason: z.string().optional(),
        source: z.string().optional(),
        by: z.string().optional(),
        otpVerified: z.boolean().optional(),
        message: z.string().optional(),
        status: z.string().optional(),
        note: z.string().nullable().optional(),
      }),
    ),
  }),
) {}

export class TopUpDoneDto extends createZodDto(
  z.object({
    date: z.string(),
    totalPaise: money,
    items: z.array(z.object({ staffNo: z.string(), fullName: z.string(), addedPaise: money, limitPaise: money, usedPaise: money, leftPaise: money })),
  }),
) {}

export const workLimitSchema = z.object({
  limitPaise: money,
  usedPaise: money,
  leftPaise: money,
  status,
  warn: z.boolean().describe('Used at least the "warn me at" percentage'),
  request: z.object({ id: z.uuid(), amountPaise: money }).nullable(),
});

export class MyLimitDto extends createZodDto(
  z.object({
    date: z.string(),
    hasLimit: z.boolean().describe('false for the super admin (no limit) and people who post no cash'),
    limitPaise: money,
    usedPaise: money,
    leftPaise: money,
    status,
    warn: z.boolean(),
    maxSinglePaise: money.nullable().describe('Largest single cash entry (null = no separate cap)'),
    byKind: z.record(z.string(), z.object({ paise: money, entries: z.number().int() })).describe('Counted entries today: deposits, withdrawals, emis, loanPayouts, fees, transfers'),
    request: request.nullable(),
    canRequest: z.boolean(),
    enforce: z.boolean(),
    resetAt: z.string(),
  }),
) {}

export class LimitRequestedDto extends createZodDto(request) {}
export class RequestDeclinedDto extends createZodDto(z.object({ id: z.uuid(), status: z.literal('declined') })) {}
export class LimitHistoryDto extends createZodDto(z.object({ staffNo: z.string(), days: z.array(z.object({ date: z.string(), limitPaise: money, usedPaise: money })) })) {}
