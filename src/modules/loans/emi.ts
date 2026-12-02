import { addMonths, type IsoDate } from '../../common/dates';

/**
 * Reducing-balance EMI maths. Same rules as the frontend (`jsk-fe/src/lib/loan.ts`): EMI and
 * monthly interest are rounded to the whole rupee, and the last EMI absorbs the rounding so the
 * balance ends at exactly ₹0. Money is in paise; rates in basis points (1200 = 12.00% a year).
 */
const RUPEE = 100;

export function emiPaise(principalPaise: number, rateBp: number, months: number): number {
  if (principalPaise <= 0 || months <= 0) return 0;
  const principal = principalPaise / RUPEE;
  const r = rateBp / 10_000 / 12;
  if (r === 0) return Math.round(principal / months) * RUPEE;
  const f = (1 + r) ** months;
  return Math.round((principal * r * f) / (f - 1)) * RUPEE;
}

/** What the application screen quotes: EMI × months (the schedule's last EMI may be a little lower). */
export function quote(principalPaise: number, rateBp: number, months: number) {
  const emi = emiPaise(principalPaise, rateBp, months);
  const totalPayablePaise = emi * months;
  return { emiPaise: emi, totalPayablePaise, totalInterestPaise: Math.max(0, totalPayablePaise - principalPaise) };
}

export type ScheduleRow = {
  n: number;
  dueDate: IsoDate;
  emiPaise: number;
  principalPaise: number;
  interestPaise: number;
  balanceAfterPaise: number;
};

export function schedule(principalPaise: number, rateBp: number, months: number, firstDueDate: IsoDate): ScheduleRow[] {
  const emi = emiPaise(principalPaise, rateBp, months);
  const rows: ScheduleRow[] = [];
  let balance = principalPaise;
  for (let n = 1; n <= months; n++) {
    const interest = Math.round((balance / RUPEE) * (rateBp / 10_000 / 12)) * RUPEE;
    const principalPart = n === months ? balance : Math.min(balance, emi - interest);
    balance -= principalPart;
    rows.push({
      n,
      dueDate: addMonths(firstDueDate, n - 1),
      emiPaise: principalPart + interest,
      principalPaise: principalPart,
      interestPaise: interest,
      balanceAfterPaise: balance,
    });
  }
  return rows;
}
