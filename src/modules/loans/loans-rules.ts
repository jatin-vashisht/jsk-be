import { addDays, addMonths, daysBetween, type IsoDate } from '../../common/dates';

/**
 * Loan rules as pure functions (PRD §5.12–5.22, §6.4). The numbers marked ⚖ are assumptions until
 * the society confirms them (TRACKER A56–A64); they match what the frontend already shows.
 */

/** ⚖ A member may borrow up to 3.5 × their deposits (steps of ₹10,000), never above the scheme maximum. */
export const ELIGIBILITY_MULTIPLE = 3.5;
/** Each guarantor blocks 20% of the loan from their own deposits (PRD §5.11). */
export const GUARANTOR_BLOCK_BP = 2000;
/** "A member can guarantee up to 3 loans at a time" (PRD §5.11). */
export const MAX_GUARANTEES = 3;
/** ⚖ Shares bought out of every new loan ("5 bought from the loan amount"). */
export const LOAN_SHARE_TOP_UP = 5;
export const EMI_DAYS = [5, 10, 15] as const;
/** Overdue more than this many days = NPA (same rule as the dashboard's portfolio card). */
export const NPA_AFTER_DAYS = 30;

const wholeRupees = (paise: number) => Math.round(paise / 100) * 100;

export function eligibleUpTo(depositsPaise: number, schemeMaxPaise: number): number {
  const step = 10_000_00;
  return Math.min(schemeMaxPaise, Math.floor((depositsPaise * ELIGIBILITY_MULTIPLE) / step) * step);
}

export function processingFee(principalPaise: number, feeBp: number, minPaise: number): number {
  return Math.max(minPaise, wholeRupees((principalPaise * feeBp) / 10_000));
}

export function blockPerGuarantor(principalPaise: number): number {
  return wholeRupees((principalPaise * GUARANTOR_BLOCK_BP) / 10_000);
}

/** The EMI day of the month after the loan is issued. */
export function firstDueDate(issuedOn: IsoDate, emiDay: number): IsoDate {
  const next = addMonths(`${issuedOn.slice(0, 8)}01`, 1);
  return `${next.slice(0, 8)}${String(emiDay).padStart(2, '0')}`;
}

export type LoanHealth = { status: 'regular' | 'due_soon' | 'overdue' | 'npa'; daysOverdue: number };

/** Regular / Due this week / Overdue n days / NPA (PRD §5.12), from the oldest unpaid due date. */
export function loanHealth(oldestUnpaidDue: IsoDate | null, nextDue: IsoDate | null, today: IsoDate): LoanHealth {
  const days = oldestUnpaidDue && oldestUnpaidDue < today ? daysBetween(oldestUnpaidDue, today) : 0;
  if (days > NPA_AFTER_DAYS) return { status: 'npa', daysOverdue: days };
  if (days > 0) return { status: 'overdue', daysOverdue: days };
  if (nextDue && nextDue <= addDays(today, 6)) return { status: 'due_soon', daysOverdue: 0 };
  return { status: 'regular', daysOverdue: 0 };
}

/** ⚖ Penal interest, worked out when the EMI is collected: the monthly rate on what is overdue, by the day. */
export function penalFor(overduePaise: number, daysLate: number, bpPerMonth: number): number {
  if (daysLate <= 0 || overduePaise <= 0) return 0;
  return wholeRupees((overduePaise * bpPerMonth * daysLate) / 10_000 / 30);
}

export function nextLoanNo(year: number, lastN: number | null): string {
  return `LN-${year}-${String((lastN ?? 0) + 1).padStart(4, '0')}`;
}

export type InstalmentDue = { n: number; dueDate: IsoDate; emiPaise: number; principalPaise: number; interestPaise: number; paidPaise: number };
export type Allocation = { n: number; penalPaise: number; interestPaise: number; principalPaise: number; emiPaidPaise: number };

/** What is still owed on an instalment: earlier payments went to its interest first. */
export function remainingOf(i: InstalmentDue) {
  const interestPaid = Math.min(i.paidPaise, i.interestPaise);
  return { interestPaise: i.interestPaise - interestPaid, principalPaise: i.principalPaise - (i.paidPaise - interestPaid) };
}

/**
 * Splits a payment over the unpaid instalments, oldest first; within each: penal (only if it is
 * late), interest, then principal. Future instalments can be paid early (no penal).
 */
export function allocatePayment(amountPaise: number, rows: InstalmentDue[], today: IsoDate, penalBpPerMonth: number) {
  let left = amountPaise;
  let maxPaise = 0;
  const allocations: Allocation[] = [];
  for (const i of [...rows].sort((a, b) => a.n - b.n)) {
    if (i.paidPaise >= i.emiPaise) continue;
    const owed = remainingOf(i);
    const penal = i.dueDate < today ? penalFor(i.emiPaise - i.paidPaise, daysBetween(i.dueDate, today), penalBpPerMonth) : 0;
    maxPaise += penal + owed.interestPaise + owed.principalPaise;
    if (left <= 0) continue;
    const p = Math.min(left, penal);
    const int = Math.min(left - p, owed.interestPaise);
    const prin = Math.min(left - p - int, owed.principalPaise);
    left -= p + int + prin;
    allocations.push({ n: i.n, penalPaise: p, interestPaise: int, principalPaise: prin, emiPaidPaise: int + prin });
  }
  const sum = (k: 'penalPaise' | 'interestPaise' | 'principalPaise') => allocations.reduce((s, a) => s + a[k], 0);
  return { allocations, totals: { penalPaise: sum('penalPaise'), interestPaise: sum('interestPaise'), principalPaise: sum('principalPaise') }, maxPaise, leftoverPaise: left };
}

/** "EMI 3", "EMI 3–4", "EMI 1, 3–5": consecutive instalments as ranges. */
export function emiLabel(ns: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < ns.length; ) {
    let j = i;
    while (j + 1 < ns.length && ns[j + 1] === ns[j] + 1) j++;
    parts.push(i === j ? `${ns[i]}` : `${ns[i]}–${ns[j]}`);
    i = j + 1;
  }
  return `EMI ${parts.join(', ')}`;
}
