import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const LEAVING_REASONS = ['Moving to another city', 'No longer needs the society', 'Unhappy with service', 'Member deceased (nominee claim)', 'Other'] as const;

export const deactivateMemberSchema = z
  .object({
    reason: z.enum(LEAVING_REASONS, { error: 'Choose a reason' }),
    requestedOn: z.iso.date({ error: 'The date the member asked to leave' }),
    notes: z.string().trim().max(300, 'Keep notes under 300 characters').default(''),
    payoutMode: z.enum(['neft', 'cash'], { error: 'Choose bank transfer or cash' }),
    reference: z.string().trim().max(40).default('').describe('The bank transfer reference (UTR); needed for NEFT'),
    closureRequestFileId: z.uuid({ error: 'Upload the signed closure request' }),
    challengeId: z.uuid(),
    otp: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
  })
  .superRefine((v, ctx) => {
    if (v.reason === 'Other' && v.notes.length < 5) ctx.addIssue({ code: 'custom', path: ['notes'], message: 'Add a note explaining the reason' });
    if (v.payoutMode === 'neft' && v.reference.length < 4) ctx.addIssue({ code: 'custom', path: ['reference'], message: 'Enter the bank transfer reference (UTR)' });
  });
export class DeactivateMemberDto extends createZodDto(deactivateMemberSchema) {}
export type DeactivateMemberInput = z.infer<typeof deactivateMemberSchema>;

const line = z.object({ accountNo: z.string(), product: z.string(), balancePaise: z.number().int(), interestPaise: z.number().int(), payoutPaise: z.number().int() });
const totals = z.object({ balancesPaise: z.number().int(), interestPaise: z.number().int(), netPaise: z.number().int() });
const check = z.object({ code: z.string(), ok: z.boolean(), title: z.string(), detail: z.string() });

export class ClosureQuoteDto extends createZodDto(
  z.object({
    memberNo: z.string(),
    fullName: z.string(),
    today: z.string(),
    checks: z.object({ checks: z.array(check), warnings: z.array(z.object({ code: z.string(), title: z.string(), detail: z.string() })), clear: z.number().int(), total: z.number().int(), allClear: z.boolean() }),
    lines: z.array(line).describe('Every open account: balance + closing interest = what the member gets'),
    totals,
    cashCapPaise: z.number().int().describe('Cash payouts above this are not allowed (Income Tax Act s.269T)'),
    cashAllowed: z.boolean(),
  }),
) {}

export class MemberDeactivatedDto extends createZodDto(
  z.object({ memberNo: z.string(), status: z.literal('deactivated'), deactivatedOn: z.string(), payoutMode: z.enum(['neft', 'cash']), reference: z.string().nullable(), receiptNo: z.string().nullable(), lines: z.array(line), totals }),
) {}
