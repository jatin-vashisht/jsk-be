/**
 * Money rules for deactivating a member (final settlement). Pure functions: the service supplies balances, rates and
 * movements. Assumptions to confirm with the society are in TRACKER.md (A94–A97).
 */

const DAY = 86_400_000;
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const addDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + DAY).toISOString().slice(0, 10);

/**
 * Interest on a savings, compulsory or recurring deposit from `from` (the last interest credit, or the opening date)
 * to `to` (the closing day): each day earns on that day's closing balance, at `rateBp` a year over 365 days.
 * `movements` are the account's money in (+) and out (−) by business date; the closing balance and the movements
 * after `from` give the balance on every day.
 */
export function accruedInterestPaise(i: { rateBp: number; from: string; to: string; closingPaise: number; movements: { date: string; signedPaise: number }[] }): number {
  const n = days(i.from, i.to);
  if (n <= 0 || i.rateBp <= 0) return 0;
  const inPeriod = i.movements.filter((m) => m.date > i.from && m.date <= i.to);
  const byDate = new Map<string, number>();
  for (const m of inPeriod) byDate.set(m.date, (byDate.get(m.date) ?? 0) + m.signedPaise);
  let balance = i.closingPaise - inPeriod.reduce((s, m) => s + m.signedPaise, 0);
  let product = 0; // Σ balance × days, in paise-days
  for (let d = i.from, k = 0; k < n; k++) {
    product += Math.max(0, balance);
    d = addDay(d);
    balance += byDate.get(d) ?? 0;
  }
  return Math.round((product * i.rateBp) / 10_000 / 365);
}

/** A fixed deposit closed before it matures: simple interest from the day it opened at the rate less `penaltyBp`. */
export function fdPrematureInterestPaise(i: { principalPaise: number; rateBp: number; from: string; to: string; penaltyBp?: number }): number {
  const n = days(i.from, i.to);
  const rate = Math.max(0, i.rateBp - (i.penaltyBp ?? 100));
  if (n <= 0 || rate <= 0 || i.principalPaise <= 0) return 0;
  return Math.round((i.principalPaise * rate * n) / 10_000 / 365);
}

export type ClosureLine = { accountNo: string; product: string; balancePaise: number; interestPaise: number; payoutPaise: number };

/** What the member gets from one account: its balance plus closing interest (old share accounts: no interest). */
export function closureLine(a: { accountNo: string; product: string; balancePaise: number; interestPaise: number }): ClosureLine {
  const interestPaise = a.product === 'SHARE' ? 0 : Math.max(0, a.interestPaise);
  return { accountNo: a.accountNo, product: a.product, balancePaise: a.balancePaise, interestPaise, payoutPaise: a.balancePaise + interestPaise };
}
