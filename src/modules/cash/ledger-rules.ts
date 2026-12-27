import type { IsoDate } from '../../common/dates';
import type { AccountProduct } from '../accounts/accounts.schema';
import type { TxnMode, TxnType } from './cash.schema';

/**
 * Double-entry rules (backend plan §6.1), pure so they are unit-tested and shared by the
 * PostingService and the demo seed. Every transaction becomes one journal entry whose lines balance.
 */

export const GL_HEADS = [
  { code: 'CASH', name: 'Cash in hand', type: 'asset' },
  { code: 'BANK', name: 'Bank account', type: 'asset' },
  { code: 'LOANS', name: 'Loans to members', type: 'asset' },
  { code: 'SB', name: 'Member savings', type: 'liability' },
  { code: 'CD', name: 'Compulsory deposits', type: 'liability' },
  { code: 'RD', name: 'Recurring deposits', type: 'liability' },
  { code: 'FD', name: 'Fixed deposits', type: 'liability' },
  { code: 'SHARE', name: 'Share capital', type: 'equity' },
  { code: 'INT_INCOME', name: 'Interest on loans', type: 'income' },
  { code: 'LATE_FEE_INCOME', name: 'Late fees', type: 'income' },
  { code: 'FEE_INCOME', name: 'Fees and charges', type: 'income' },
  { code: 'INT_EXPENSE', name: 'Interest on deposits', type: 'expense' },
] as const;
export type GlCode = (typeof GL_HEADS)[number]['code'];
export const GL_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;

export type Leg = { gl: GlCode; accountId?: string | null; loanId?: string | null; debitPaise: number; creditPaise: number };

export type LegInput = {
  type: TxnType;
  mode: TxnMode;
  amountPaise: number;
  /** The member account the money goes into / comes out of (deposit, withdrawal, share, interest, closure payout). */
  account?: { id: string; product: AccountProduct } | null;
  loanId?: string | null;
  /** Internal transfers and auto-debits: the savings account the money comes from (or goes to). */
  sourceAccountId?: string | null;
  /** EMI split. Without one the whole EMI reduces principal. */
  allocation?: { principalPaise: number; interestPaise: number; lateFeePaise?: number } | null;
};

/** Where the money physically is: cash drawer, the society's bank, or another member account. */
function moneySide(i: LegInput): Omit<Leg, 'debitPaise' | 'creditPaise'> {
  if (i.mode === 'cash') return { gl: 'CASH' };
  if ((i.mode === 'transfer' || i.mode === 'auto_debit') && i.sourceAccountId) return { gl: 'SB', accountId: i.sourceAccountId };
  return { gl: 'BANK' }; // UPI, cheque, NEFT, or a transfer from the member's own bank
}

const dr = (side: Omit<Leg, 'debitPaise' | 'creditPaise'>, paise: number): Leg => ({ ...side, debitPaise: paise, creditPaise: 0 });
const cr = (side: Omit<Leg, 'debitPaise' | 'creditPaise'>, paise: number): Leg => ({ ...side, debitPaise: 0, creditPaise: paise });

/** The balanced journal lines for one transaction. Throws when the input can't be booked. */
export function journalLegs(i: LegInput): Leg[] {
  const amount = i.amountPaise;
  if (!Number.isInteger(amount) || amount <= 0) throw new Error('amount must be a positive whole number of paise');
  const acct = () => {
    if (!i.account) throw new Error(`${i.type} needs an account`);
    return { gl: i.account.product as GlCode, accountId: i.account.id };
  };
  switch (i.type) {
    case 'deposit':
    case 'share':
    case 'transfer':
      return [dr(moneySide(i), amount), cr(acct(), amount)];
    case 'withdrawal':
    case 'closure_payout':
      return [dr(acct(), amount), cr(moneySide(i), amount)];
    case 'fee':
      return [dr(moneySide(i), amount), cr({ gl: 'FEE_INCOME' }, amount)];
    case 'interest':
      return [dr({ gl: 'INT_EXPENSE' }, amount), cr(acct(), amount)];
    case 'disbursal':
      if (!i.loanId) throw new Error('disbursal needs a loan');
      return [dr({ gl: 'LOANS', loanId: i.loanId }, amount), cr(moneySide(i), amount)];
    case 'emi': {
      if (!i.loanId) throw new Error('emi needs a loan');
      const a = i.allocation ?? { principalPaise: amount, interestPaise: 0, lateFeePaise: 0 };
      const lateFee = a.lateFeePaise ?? 0;
      if (a.principalPaise + a.interestPaise + lateFee !== amount) throw new Error('EMI allocation must add up to the amount');
      const legs = [dr(moneySide(i), amount)];
      if (a.principalPaise > 0) legs.push(cr({ gl: 'LOANS', loanId: i.loanId }, a.principalPaise));
      if (a.interestPaise > 0) legs.push(cr({ gl: 'INT_INCOME' }, a.interestPaise));
      if (lateFee > 0) legs.push(cr({ gl: 'LATE_FEE_INCOME' }, lateFee));
      return legs;
    }
    default:
      throw new Error(`${i.type} is posted by its own flow`);
  }
}

/** Indian financial year of a business date: 2026-11-12 → "2026-27", 2027-03-31 → "2026-27". */
export function fiscalYear(date: IsoDate): string {
  const [y, m] = date.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
/** Receipt numbers: money in RCPT-2026-27-000123, money out PAY-2026-27-000045, reversals REV-2026-27-000001 (per financial year). */
/** Receipt numbers: money in RCPT-2026-27-000123, money out PAY-2026-27-000045 (per financial year). */
export function receiptNo(series: 'RCPT' | 'PAY' | 'REV' | 'DSB', fy: string, n: number): string {
  return `${series}-${fy}-${String(n).padStart(6, '0')}`;
}
