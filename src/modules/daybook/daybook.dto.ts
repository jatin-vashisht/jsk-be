import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { isRealDate } from '../../common/dates';
import { DAY_HEADS } from './daybook-rules';

/** Day book (PRD §5.27) and day end (PRD §6.7). Money in paise. */

const isoDate = z.string().refine(isRealDate, 'Pick a date').describe('YYYY-MM-DD (India calendar date)');

export const dayBookQuery = z.object({
  date: isoDate.optional().describe('Default: today'),
  branch: z.string().trim().toUpperCase().optional().describe('Branch code (HO, BADLI…)'),
  staff: z.string().trim().toUpperCase().optional().describe('Staff ID of who posted (STF-004)'),
  head: z.enum(DAY_HEADS, { error: 'Unknown head' }).optional(),
  cashOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true')
    .describe('Cash book: cash entries only'),
});
export class DayBookQueryDto extends createZodDto(dayBookQuery) {}
export type DayBookQuery = z.infer<typeof dayBookQuery>;

export class DateParamDto extends createZodDto(z.object({ date: isoDate })) {}

export class CountDto extends createZodDto(
  z.object({
    countedCashPaise: z.number({ error: 'Enter the cash counted' }).int('Whole paise only').min(0, 'Enter the cash counted').describe('All the cash in hand at day end, paise'),
    note: z.string().trim().max(300, 'Keep notes under 300 characters').optional().describe("Required (5+ characters) when it doesn't match the expected cash"),
  }),
) {}

const code = { challengeId: z.uuid({ error: 'Ask for a code first' }), otp: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') };
export class ApproveDayDto extends createZodDto(z.object({ ...code, note: z.string().trim().max(300, 'Keep notes under 300 characters').optional() })) {}
export class ReopenDayDto extends createZodDto(
  z.object({
    ...code,
    reason: z.string({ error: 'Give a reason (at least 5 characters) for the audit log.' }).trim().min(5, 'Give a reason (at least 5 characters) for the audit log.').max(300, 'Keep it under 300 characters'),
  }),
) {}

const person = z.object({ staffNo: z.string(), fullName: z.string() });
const status = z.enum(['open', 'counted', 'approved']).describe('open: not counted yet (or reopened) · counted: waiting for the super admin · approved: day closed');
const total = z.object({ totalPaise: z.number().int(), count: z.number().int(), cashPaise: z.number().int().describe('Of which cash') });

export const dayBookSchema = z.object({
  date: z.string(),
  label: z.string().describe('Thu, 12 Nov 2026'),
  isToday: z.boolean(),
  status,
  closedAt: z.string().nullable().describe('7:02 PM when approved'),
  closedBy: z.string().nullable(),
  filters: z.object({ branch: z.string().nullable(), staff: z.string().nullable(), head: z.string().nullable(), cashOnly: z.boolean() }),
  cash: z
    .object({
      openingPaise: z.number().int().describe('Cash in hand at the start of the day (cash ledger)'),
      inPaise: z.number().int(),
      outPaise: z.number().int(),
      expectedClosingPaise: z.number().int(),
      countedPaise: z.number().int().nullable(),
      differencePaise: z.number().int().nullable().describe('counted − expected'),
    })
    .describe('Society-wide; filters do not change it'),
  previous: z.object({ date: z.string(), label: z.string(), status, countedPaise: z.number().int().nullable() }).nullable().describe('The last earlier day with a day book'),
  receipts: total.describe('For the filtered entries'),
  payments: total.describe('For the filtered entries'),
  entries: z.array(
    z.object({
      txnNo: z.string(),
      time: z.string(),
      postedAt: z.string(),
      voucher: z.string(),
      member: z.object({ memberNo: z.string(), fullName: z.string() }).nullable(),
      head: z.enum(DAY_HEADS),
      detail: z.string(),
      mode: z.string(),
      receiptPaise: z.number().int(),
      paymentPaise: z.number().int(),
      staff: person.nullable(),
      branch: z.object({ code: z.string(), name: z.string() }),
      reversed: z.object({ voucher: z.string().nullable(), date: z.string() }).nullable().describe('Reversed later (the reversal is in that day’s book)'),
    }),
  ),
  totalsByHead: z.array(z.object({ head: z.enum(DAY_HEADS), receiptsPaise: z.number().int(), receiptsCount: z.number().int(), paymentsPaise: z.number().int(), paymentsCount: z.number().int() })),
  signOff: z.object({
    counted: z.object({ by: person, at: z.string(), countedPaise: z.number().int(), expectedPaise: z.number().int(), differencePaise: z.number().int(), differenceText: z.string(), note: z.string().nullable() }).nullable(),
    approved: z.object({ by: person, at: z.string(), otpVerified: z.literal(true), note: z.string().nullable() }).nullable(),
    reopened: z.object({ by: person, at: z.string(), reason: z.string() }).nullable(),
  }),
  options: z.object({
    days: z.array(z.object({ date: z.string(), label: z.string(), status, entries: z.number().int() })).describe('Today and the last 30 days with entries or a day book'),
    branches: z.array(z.object({ code: z.string(), name: z.string() })),
    staff: z.array(person).describe('Who posted entries that day'),
    heads: z.array(z.enum(DAY_HEADS)),
  }),
  can: z.object({ count: z.boolean(), approve: z.boolean(), reopen: z.boolean() }).describe('For the signed-in person'),
});
export class DayBookDto extends createZodDto(dayBookSchema) {}
export type DayBook = z.infer<typeof dayBookSchema>;
