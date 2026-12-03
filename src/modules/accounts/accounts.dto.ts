import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { COUNTER_MODES } from '../cash/cash.dto';
import { FD_MATURITY_INSTRUCTIONS } from './accounts.schema';

/** Open a deposit account (PRD §5.23 "Open account", gap G5). The opening money is posted like any deposit. */

const money = (min: number, minMessage: string) =>
  z.number({ error: 'Enter the amount' }).int('Whole rupees only').multipleOf(100, 'Whole rupees only').min(min, minMessage).max(1_00_00_000_00, 'Up to ₹1,00,00,000').describe('paise');

/** Non-cash money needs a reference, unless it comes from the member's own savings account. */
export function requireReference(v: { mode: string; reference?: string; sourceAccountNo?: string }, ctx: z.RefinementCtx, posting = true) {
  const internal = v.mode === 'transfer' && !!v.sourceAccountNo;
  if (posting && v.mode !== 'cash' && !internal && (v.reference ?? '').length < 4) {
    ctx.addIssue({ code: 'custom', path: ['reference'], message: v.mode === 'cheque' ? 'Enter the cheque number' : 'Enter the UPI / bank reference' });
  }
}

const months = (min: number, max: number) => z.number({ error: `Between ${min} and ${max} months` }).int(`Between ${min} and ${max} months`).min(min, `Between ${min} and ${max} months`).max(max, `Between ${min} and ${max} months`);

export const openAccountSchema = z
  .object({
    memberNo: z.string({ error: 'Select the member' }).trim().toUpperCase().min(1, 'Select the member'),
    product: z.enum(['SB', 'RD', 'FD'], { error: 'Pick savings, recurring or fixed deposit' }),
    mode: z.enum(COUNTER_MODES, { error: 'Pick how the money is paid' }),
    reference: z.string().trim().max(60).optional(),
    sourceAccountNo: z.string().trim().toUpperCase().optional().describe('Pay from this member’s own savings account (mode "transfer")'),
    openingDepositPaise: money(0, "Can't be negative").optional().describe('SB: optional opening deposit'),
    instalmentPaise: money(100_00, 'At least ₹100').optional().describe('RD: monthly instalment; the first one is paid now'),
    tenureMonths: months(12, 60).optional().describe('RD: 12–60 months'),
    principalPaise: money(1_000_00, 'At least ₹1,000').optional().describe('FD: amount'),
    termMonths: months(12, 36).optional().describe('FD: 12–36 months'),
    maturityInstruction: z.enum(FD_MATURITY_INSTRUCTIONS, { error: 'Pick what happens at maturity' }).optional().describe('FD: default payout_sb'),
  })
  .superRefine((v, ctx) => {
    const need = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.product === 'RD') {
      if (v.instalmentPaise === undefined) need('instalmentPaise', 'Enter the instalment');
      if (v.tenureMonths === undefined) need('tenureMonths', 'Between 12 and 60 months');
    }
    if (v.product === 'FD') {
      if (v.principalPaise === undefined) need('principalPaise', 'Enter the amount');
      if (v.termMonths === undefined) need('termMonths', 'Between 12 and 36 months');
    }
    const amount = v.product === 'SB' ? (v.openingDepositPaise ?? 0) : v.product === 'RD' ? (v.instalmentPaise ?? 0) : (v.principalPaise ?? 0);
    requireReference(v, ctx, amount > 0);
  });
export class OpenAccountDto extends createZodDto(openAccountSchema) {}
export type OpenAccountInput = z.infer<typeof openAccountSchema>;

export const accountDetailSchema = z.object({
  accountNo: z.string(),
  product: z.enum(['SB', 'CD', 'RD', 'FD', 'SHARE']),
  productName: z.string(),
  status: z.string(),
  openedOn: z.string(),
  closedOn: z.string().nullable(),
  rateBp: z.number().int(),
  balancePaise: z.number().int(),
  blockedPaise: z.number().int(),
  heldPaise: z.number().int().describe('Withdrawals waiting for a countersign'),
  availablePaise: z.number().int().describe('balance − blocked − held'),
  member: z.object({ memberNo: z.string(), fullName: z.string(), mobile: z.string() }),
  branch: z.object({ id: z.uuid(), name: z.string() }),
  rd: z.object({ instalmentPaise: z.number().int(), tenureMonths: z.number().int(), instalmentDay: z.number().int(), maturityDate: z.string(), paidInstalments: z.number().int() }).nullable(),
  fd: z.object({ principalPaise: z.number().int(), termMonths: z.number().int(), maturityDate: z.string(), maturityInstruction: z.enum(FD_MATURITY_INSTRUCTIONS) }).nullable(),
});
export class AccountDetailDto extends createZodDto(accountDetailSchema) {}
