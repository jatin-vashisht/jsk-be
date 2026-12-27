import { HttpStatus } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { AppError } from '../../common/errors';
import { rupees } from '../../common/money';

/** Entry types a reversal can undo today (EMIs: the Loans module undoes the instalments). Disbursals and interest: not yet. */
export const REVERSIBLE_TYPES = ['deposit', 'withdrawal', 'fee', 'share', 'emi'] as const;

type Entry = { txnNo: string; type: string; status: string };

/**
 * The other completed entries on the same receipt (`t` = transactions): same number, same member, same
 * day. A receipt is one document; the extra conditions keep older numbering from joining unrelated
 * entries. PostingService.reverse applies the same rule.
 */
export function sameReceipt(t: { receiptNo: string | null; memberId: string | null; businessDate: string }) {
  return sql`t.receipt_no = ${t.receiptNo} and t.member_id = ${t.memberId} and t.business_date = ${t.businessDate} and t.status = 'completed'`;
}

/** Why an entry can't be reversed, or null when it can. */
export function reversalProblem(e: Entry): AppError | null {
  if (e.type === 'reversal') return new AppError(HttpStatus.CONFLICT, 'NOT_REVERSIBLE', "A reversal can't itself be reversed.");
  if (e.status === 'reversed') return new AppError(HttpStatus.CONFLICT, 'NOT_REVERSIBLE', `${e.txnNo} has already been reversed.`);
  if (e.status !== 'completed') return new AppError(HttpStatus.CONFLICT, 'NOT_REVERSIBLE', 'Only completed entries can be reversed.');
  if (!(REVERSIBLE_TYPES as readonly string[]).includes(e.type)) return new AppError(HttpStatus.CONFLICT, 'REVERSAL_NOT_SUPPORTED', "Interest, loan disbursal, top-up and part-payment entries can't be reversed here yet.");
  return null;
}

export function notPending(txnNo: string) {
  return new AppError(HttpStatus.CONFLICT, 'NOT_PENDING', `${txnNo} isn't waiting for a countersign.`);
}

export function ownEntry() {
  return new AppError(HttpStatus.FORBIDDEN, 'OWN_ENTRY', 'Someone else must countersign your own entry.');
}

/** "Only ₹40,000 is available in SB-1001 (₹10,000 is blocked as security, ₹60,000 is waiting for a countersign)." */
export function insufficientFunds(a: { accountNo: string; balancePaise: number; blockedPaise: number }, heldPaise: number) {
  const available = a.balancePaise - a.blockedPaise - heldPaise;
  const why = [a.blockedPaise > 0 && `${rupees(a.blockedPaise)} is blocked as security`, heldPaise > 0 && `${rupees(heldPaise)} is waiting for a countersign`].filter(Boolean);
  return new AppError(HttpStatus.CONFLICT, 'INSUFFICIENT_FUNDS', `Only ${rupees(Math.max(0, available))} is available in ${a.accountNo}${why.length ? ` (${why.join(', ')})` : ''}.`, {
    availablePaise: available,
  });
}
