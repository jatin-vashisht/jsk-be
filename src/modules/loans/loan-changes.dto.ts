import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { PART_PAYMENT_CHOICES } from './emi';

/** Part-payment and top-up of a running loan (upstream frontend Dec 2026). Messages match the screens. */
const rupeesPaise = (empty: string) => z.number({ error: empty }).int('Whole rupees only').positive(empty).multipleOf(100, 'Whole rupees only');
const optionalPaise = z.coerce.number().int().positive().multipleOf(100).optional();

export class PartPaymentQueryDto extends createZodDto(z.object({ amountPaise: optionalPaise.describe('Quote both choices for this amount') })) {}

export class PartPaymentDto extends createZodDto(
  z.object({
    amountPaise: rupeesPaise('Enter the part-payment').describe('paise; straight to the principal, no charge'),
    choice: z.enum(PART_PAYMENT_CHOICES, { error: 'Choose a lower EMI or a shorter loan' }).describe('reduce_emi keeps the end date; reduce_tenure keeps the EMI'),
    mode: z.enum(['cash', 'upi', 'cheque', 'neft', 'transfer'], { error: 'Pick how the money is paid' }).describe('cash counts against the daily work limit (EMIs); transfer = from the borrower’s savings'),
    reference: z.string().trim().max(60, 'Keep it under 60 characters').optional().describe('UPI / bank reference or cheque number (required unless cash or a transfer)'),
    sourceAccountNo: z.string().trim().toUpperCase().optional().describe("Transfer: the borrower's own savings account"),
    remarks: z.string().trim().max(120, 'Keep remarks under 120 characters').optional(),
    idempotencyKey: z.string().trim().min(8).max(100).optional(),
  }),
) {}

export class TopUpQueryDto extends createZodDto(
  z.object({ amountPaise: optionalPaise.describe('Quote this top-up'), months: z.coerce.number().int().positive().optional(), emiDay: z.coerce.number().int().positive().optional() }),
) {}

export class TopUpRequestDto extends createZodDto(
  z.object({
    amountPaise: rupeesPaise('Enter the top-up amount').describe('paise; the 1% fee (minimum ₹250) comes out of it'),
    months: z.number({ error: 'Choose the new tenure' }).int().positive('Choose the new tenure').describe("New tenure for the whole new principal: one of the scheme's tenures"),
    emiDay: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(20)], { error: 'Choose the 5th, 10th, 15th or 20th' }).describe('Day of the month the EMIs fall on'),
    purpose: z.string({ error: 'Say what the money is for' }).trim().max(200, 'Keep it under 200 characters'),
  }),
) {}

export class TopUpApproveDto extends createZodDto(
  z.object({ challengeId: z.uuid({ error: 'Ask for a code first' }), otp: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') }),
) {}

// ── Responses ────────────────────────────────────────────────────────────────────────────────
const money = z.number().int();
const staffRef = z.object({ staffNo: z.string(), fullName: z.string() });
const option = z.object({ outstandingAfterPaise: money, emiPaise: money, monthsLeft: z.number().int(), endsOn: z.string(), interestSavedPaise: money });

export class PartPaymentScreenDto extends createZodDto(
  z.object({
    loanNo: z.string(),
    outstandingPaise: money,
    emiPaise: money,
    monthsLeft: z.number().int(),
    nextEmi: z.object({ n: z.number().int(), dueDate: z.string() }).nullable(),
    endsOn: z.string().nullable(),
    overdueEmis: z.number().int().describe('Due or overdue EMIs: collect them first'),
    savings: z.object({ accountNo: z.string(), availablePaise: money }).nullable(),
    options: z.object({ reduce_emi: option, reduce_tenure: option }).nullable().describe('Both choices for ?amountPaise='),
  }),
) {}

export class PartPaymentReceiptDto extends createZodDto(
  z.object({
    txnNo: z.string(),
    receiptNo: z.string(),
    postedAt: z.string(),
    loanNo: z.string(),
    amountPaise: money,
    choice: z.enum(PART_PAYMENT_CHOICES),
    mode: z.string(),
    reference: z.string().nullable(),
    outstandingAfterPaise: money,
    emiPaise: money,
    monthsLeft: z.number().int(),
    endsOn: z.string().nullable(),
    interestSavedPaise: money,
    closed: z.boolean(),
    member: z.object({ memberNo: z.string(), fullName: z.string() }),
    sourceAccount: z.object({ accountNo: z.string(), balanceAfterPaise: money }).nullable(),
    postedBy: staffRef,
  }),
) {}

const topUpView = z.object({
  id: z.string().describe('TOP-2026-0001'),
  loanNo: z.string(),
  status: z.enum(['pending', 'approved', 'cancelled']),
  amountPaise: money,
  months: z.number().int(),
  emiDay: z.number().int(),
  firstDueDate: z.string(),
  purpose: z.string(),
  feePaise: money,
  blocks: z.array(z.object({ accountNo: z.string(), amountPaise: money })),
  requestedBy: staffRef.nullable(),
  requestedAt: z.string(),
  decidedBy: staffRef.nullable(),
  decidedAt: z.string().nullable(),
});

export class TopUpScreenDto extends createZodDto(
  z.object({
    loanNo: z.string(),
    outstandingPaise: money,
    emiPaise: money,
    monthsLeft: z.number().int(),
    nextEmi: z.object({ n: z.number().int(), dueDate: z.string() }).nullable(),
    overdueEmis: z.number().int(),
    limitPaise: money.describe('At most ₹1,00,000 and never past the scheme maximum'),
    scheme: z.object({ code: z.string(), name: z.string(), tenuresMonths: z.array(z.number().int()), maxAmountPaise: money }),
    emiDays: z.array(z.number().int()),
    fee: z.object({ bp: z.number().int(), minPaise: money }),
    pending: topUpView.nullable(),
    guarantors: z.array(z.object({ memberNo: z.string(), fullName: z.string(), freePaise: money, blocks: z.array(z.object({ accountNo: z.string(), amountPaise: money })), ok: z.boolean() })),
    quote: z
      .object({ principalPaise: money, emiPaise: money, months: z.number().int(), firstDueDate: z.string(), feePaise: money, payoutPaise: money, blockEachPaise: money, totalInterestPaise: money })
      .nullable(),
  }),
) {}

export class TopUpRequestedDto extends createZodDto(topUpView.extend({ payoutPaise: money, emiPaise: money, principalPaise: money })) {}
export class TopUpCancelledDto extends createZodDto(z.object({ id: z.string(), status: z.literal('cancelled') })) {}
export class TopUpApprovedDto extends createZodDto(
  z.object({
    id: z.string(),
    status: z.literal('approved'),
    loanNo: z.string(),
    voucherNo: z.string(),
    txnNo: z.string(),
    amountPaise: money,
    feePaise: money,
    payoutPaise: money,
    account: z.object({ accountNo: z.string(), balanceAfterPaise: money }).nullable(),
    principalOutstandingPaise: money,
    emiPaise: money,
    monthsLeft: z.number().int(),
    firstDueDate: z.string(),
  }),
) {}
