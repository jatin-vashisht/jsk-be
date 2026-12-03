import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/** Record payment (PRD §5.25): deposits and withdrawals at the counter. Messages match `validation/payment.ts`. */
export const COUNTER_MODES = ['cash', 'upi', 'cheque', 'neft', 'transfer'] as const;

export const recordPaymentSchema = z
  .object({
    kind: z.enum(['deposit', 'withdrawal'], { error: 'Pick deposit or withdrawal' }),
    accountNo: z.string({ error: 'Select the account or loan' }).trim().toUpperCase().min(1, 'Select the account or loan'),
    amountPaise: z
      .number({ error: 'Enter the amount' })
      .int('Whole rupees only')
      .positive('Enter the amount')
      .multipleOf(100, 'Whole rupees only')
      .max(10_00_000_00, 'Amounts over ₹10,00,000 need the branch manager')
      .describe('paise'),
    mode: z.enum(COUNTER_MODES, { error: 'Pick how the money is paid' }),
    reference: z.string().trim().max(60, 'Keep it under 60 characters').optional().describe('UPI / bank reference or cheque number (required unless cash or a transfer from savings)'),
    sourceAccountNo: z.string().trim().toUpperCase().optional().describe('Deposit by transfer from this member’s own savings account'),
    remarks: z.string().trim().max(120, 'Keep remarks under 120 characters').optional(),
    idempotencyKey: z.string().trim().min(8).max(100).optional().describe('Send the same key again to get the same receipt instead of a second posting'),
  })
  .superRefine((v, ctx) => {
    const internal = v.mode === 'transfer' && !!v.sourceAccountNo;
    if (v.mode !== 'cash' && !internal && (v.reference ?? '').length < 4) {
      ctx.addIssue({ code: 'custom', path: ['reference'], message: v.mode === 'cheque' ? 'Enter the cheque number' : 'Enter the UPI / bank reference' });
    }
  });
export class RecordPaymentDto extends createZodDto(recordPaymentSchema) {}
export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;

const staffBrief = z.object({ staffNo: z.string(), fullName: z.string() });

export const receiptSchema = z.object({
  txnNo: z.string(),
  receiptNo: z.string().nullable().describe('null while a large withdrawal waits for its countersign'),
  status: z.enum(['completed', 'pending_countersign']).describe('pending_countersign (HTTP 202): above the society threshold, nothing paid yet, the amount is held'),
  businessDate: z.string(),
  postedAt: z.string(),
  kind: z.string(),
  mode: z.string(),
  amountPaise: z.number().int(),
  reference: z.string().nullable(),
  remarks: z.string().nullable(),
  member: z.object({ memberNo: z.string(), fullName: z.string() }),
  account: z.object({ accountNo: z.string(), product: z.string(), balanceBeforePaise: z.number().int(), balanceAfterPaise: z.number().int() }),
  sourceAccount: z.object({ accountNo: z.string(), balanceAfterPaise: z.number().int() }).nullable(),
  postedBy: staffBrief,
  countersignedBy: staffBrief.nullable(),
  branch: z.object({ name: z.string() }),
});
export class ReceiptDto extends createZodDto(receiptSchema) {}
