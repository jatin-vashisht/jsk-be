import { rupees } from '../../common/money';
import type { DayBookStatus } from './daybook.schema';

/**
 * Day book wording and rules (PRD §5.27, §6.7). Pure functions so they are unit-tested.
 * "Heads" are the account heads the day book groups vouchers by (Figma "Totals by head").
 */
export const DAY_HEADS = ['Savings', 'Compulsory deposits', 'Recurring deposits', 'Fixed deposits', 'EMI collections', 'Loans issued', 'Interest paid', 'Admission & fees'] as const;
export type DayHead = (typeof DAY_HEADS)[number];

const PRODUCT_HEAD: Record<string, DayHead> = { SB: 'Savings', CD: 'Compulsory deposits', RD: 'Recurring deposits', FD: 'Fixed deposits', SHARE: 'Admission & fees' };

export type VoucherKind = { type: string; product: string | null; original?: { type: string; product: string | null } | null };

/** Which head a voucher belongs to. A reversal sits under the head of the entry it undoes. */
export function headOf(v: VoucherKind): DayHead {
  if (v.type === 'reversal' && v.original) return headOf({ type: v.original.type, product: v.original.product });
  switch (v.type) {
    case 'emi':
      return 'EMI collections';
    case 'disbursal':
      return 'Loans issued';
    case 'interest':
      return 'Interest paid';
    case 'fee':
    case 'share':
      return 'Admission & fees';
    default:
      return (v.product && PRODUCT_HEAD[v.product]) || 'Savings';
  }
}

const MODE_LABEL: Record<string, string> = { upi: 'UPI', cheque: 'Cheque', neft: 'NEFT', transfer: 'Transfer', auto_debit: 'Auto-debit', system: 'System' };

export type VoucherDetail = VoucherKind & { mode: string; loanNo: string | null; accountNo: string | null; originalVoucher?: string | null };

/** "Savings deposit", "RD instalment", "EMI · LN-2026-0148", "Savings withdrawal · NEFT", "Reversal of RCPT-…". */
export function voucherDetail(v: VoucherDetail): string {
  let text: string;
  switch (v.type) {
    case 'deposit':
      text = v.product === 'RD' ? 'RD instalment' : v.product === 'FD' ? 'New FD' : v.product === 'CD' ? 'Compulsory deposit' : 'Savings deposit';
      break;
    case 'withdrawal':
      text = v.product === 'FD' ? 'FD closure' : 'Savings withdrawal';
      break;
    case 'emi':
      text = v.loanNo ? `EMI · ${v.loanNo}` : 'EMI';
      break;
    case 'disbursal':
      text = v.loanNo ? `Loan issued · ${v.loanNo}` : 'Loan issued';
      break;
    case 'fee':
      text = 'Admission & fees';
      break;
    case 'share':
      text = 'Shares';
      break;
    case 'interest':
      text = v.accountNo ? `Interest · ${v.accountNo}` : 'Interest';
      break;
    case 'closure_payout':
      text = 'Closure payout';
      break;
    case 'reversal':
      text = v.originalVoucher ? `Reversal of ${v.originalVoucher}` : 'Reversal';
      break;
    default:
      text = 'Transfer';
  }
  const mode = MODE_LABEL[v.mode];
  return mode ? `${text} · ${mode}` : text;
}

/** "matched", "₹250 short", "₹100 excess" (counted − expected). */
export function differenceText(differencePaise: number): string {
  if (differencePaise === 0) return 'matched';
  return differencePaise < 0 ? `${rupees(-differencePaise)} short` : `${rupees(differencePaise)} excess`;
}

export type DayActions = { count: boolean; approve: boolean; reopen: boolean };

/**
 * What the signed-in person can do with the day book of `date`:
 * - count: the day isn't closed and isn't in the future (cash.post + reports.view);
 * - approve: the cash is counted (super admin);
 * - reopen: today's closed day only, because entries can only be posted today (super admin).
 */
export function dayActions(status: DayBookStatus, date: string, today: string, perms: { count: boolean; superAdmin: boolean }): DayActions {
  return {
    count: perms.count && status !== 'approved' && date <= today,
    approve: perms.superAdmin && status === 'counted',
    reopen: perms.superAdmin && status === 'approved' && date === today,
  };
}
