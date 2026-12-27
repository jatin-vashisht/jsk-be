import { addMonths, type IsoDate } from '../../common/dates';

/**
 * Reducing-balance loan maths. Same rules as the frontend (`jsk-fe/src/lib/loan.ts`, Dec 2026):
 * - EMI and monthly interest are rounded to the whole rupee. With a month count, the last EMI absorbs the
 *   rounding so the balance ends at exactly ₹0. Without one, EMIs run until the balance is cleared.
 * - Interest is 1.5 % a month (1800 bp a year) for every scheme; the rate comes from the loan.
 * - Part-payment: no charge; "reduce EMI" keeps the end date, "reduce tenure" keeps the EMI.
 * - Top-up: new principal = outstanding + top-up, EMI worked out again, 1 % fee (minimum ₹250) taken from
 *   the top-up, each guarantor blocks 20 % of the top-up more; at most ₹1,00,000 and never past the
 *   scheme maximum.
 * Money is in paise; rates in basis points a year (1800 = 18 % = 1.5 % a month).
 */
const RUPEE = 100;
const wholeRupees = (paise: number) => Math.round(paise / RUPEE) * RUPEE;

/** One top-up adds at most this much (⚖ the frontend's TOP_UP_CAP). */
export const TOP_UP_CAP_PAISE = 100_000_00;
/** Each guarantor blocks this share of the top-up more (same as for the loan). */
const TOP_UP_BLOCK_BP = 2000;

export function emiPaise(principalPaise: number, rateBp: number, months: number): number {
  if (principalPaise <= 0 || months <= 0) return 0;
  const principal = principalPaise / RUPEE;
  const r = rateBp / 10_000 / 12;
  if (r === 0) return Math.round(principal / months) * RUPEE;
  const f = (1 + r) ** months;
  return Math.round((principal * r * f) / (f - 1)) * RUPEE;
}

export type ScheduleRow = {
  n: number;
  dueDate: IsoDate;
  emiPaise: number;
  principalPaise: number;
  interestPaise: number;
  balanceAfterPaise: number;
};

/** Monthly interest on a balance, rounded to the rupee. */
function interestOn(balancePaise: number, rateBp: number): number {
  return Math.round((balancePaise / RUPEE) * (rateBp / 10_000 / 12)) * RUPEE;
}

const sumInterest = (rows: ScheduleRow[]) => rows.reduce((s, r) => s + r.interestPaise, 0);

/**
 * Pays a balance down with a fixed EMI. With `months`, the last EMI is adjusted so the balance ends at ₹0
 * in that month; without it, EMIs run until the balance is cleared (the last one is smaller).
 */
export function amortize(balancePaise: number, rateBp: number, emi: number, firstDueDate: IsoDate, opts: { months?: number; startN?: number } = {}): ScheduleRow[] {
  const rows: ScheduleRow[] = [];
  const startN = opts.startN ?? 1;
  let left = balancePaise;
  for (let k = 0; left > 0 && k < 600; k++) {
    const interest = interestOn(left, rateBp);
    const isLast = opts.months !== undefined && k === opts.months - 1;
    if (!isLast && emi <= interest) throw new Error("The EMI doesn't cover the interest");
    const principal = isLast ? left : Math.min(left, emi - interest);
    left -= principal;
    rows.push({ n: startN + k, dueDate: addMonths(firstDueDate, k), emiPaise: principal + interest, principalPaise: principal, interestPaise: interest, balanceAfterPaise: left });
    if (isLast) break;
  }
  return rows;
}

/** Full repayment schedule for a new loan (last EMI adjusted to end at ₹0). */
export function schedule(principalPaise: number, rateBp: number, months: number, firstDueDate: IsoDate): ScheduleRow[] {
  return amortize(principalPaise, rateBp, emiPaise(principalPaise, rateBp, months), firstDueDate, { months });
}

/** What the application screen quotes: the EMI, and the interest and total actually charged by the schedule. */
export function quote(principalPaise: number, rateBp: number, months: number) {
  const emi = emiPaise(principalPaise, rateBp, months);
  if (!emi) return { emiPaise: 0, totalPayablePaise: 0, totalInterestPaise: 0 };
  const totalInterestPaise = sumInterest(schedule(principalPaise, rateBp, months, '2000-01-01'));
  return { emiPaise: emi, totalPayablePaise: principalPaise + totalInterestPaise, totalInterestPaise };
}

// ── Part-payment ──────────────────────────────────────────────────────────────────────────────
export const PART_PAYMENT_CHOICES = ['reduce_emi', 'reduce_tenure'] as const;
export type PartPaymentChoice = (typeof PART_PAYMENT_CHOICES)[number];

export type PartPaymentInput = {
  /** Principal outstanding before the payment. */
  outstandingPaise: number;
  /** Current EMI. */
  emiPaise: number;
  /** EMIs left on the current schedule. */
  monthsLeft: number;
  amountPaise: number;
  rateBp: number;
  choice: PartPaymentChoice;
  /** Due date of the next EMI: the new schedule starts here. */
  nextDueDate: IsoDate;
  /** Number of the next EMI, so the new schedule continues the old numbering. */
  nextN: number;
};

export function partPayment(p: PartPaymentInput) {
  if (p.amountPaise <= 0) throw new Error('Enter the part-payment');
  if (p.amountPaise > p.outstandingPaise) throw new Error("A part-payment can't be more than the outstanding");
  const before = amortize(p.outstandingPaise, p.rateBp, p.emiPaise, p.nextDueDate, { months: p.monthsLeft, startN: p.nextN });
  const outstandingPaise = p.outstandingPaise - p.amountPaise;
  if (outstandingPaise === 0) return { outstandingPaise: 0, emiPaise: 0, monthsLeft: 0, schedule: [] as ScheduleRow[], endsOn: p.nextDueDate, interestSavedPaise: sumInterest(before) };
  const emi = p.choice === 'reduce_emi' ? emiPaise(outstandingPaise, p.rateBp, p.monthsLeft) : p.emiPaise;
  const rows =
    p.choice === 'reduce_emi'
      ? amortize(outstandingPaise, p.rateBp, emi, p.nextDueDate, { months: p.monthsLeft, startN: p.nextN })
      : amortize(outstandingPaise, p.rateBp, emi, p.nextDueDate, { startN: p.nextN });
  return { outstandingPaise, emiPaise: emi, monthsLeft: rows.length, schedule: rows, endsOn: rows.at(-1)!.dueDate, interestSavedPaise: sumInterest(before) - sumInterest(rows) };
}

// ── Top-up ────────────────────────────────────────────────────────────────────────────────────
export type TopUpInput = {
  outstandingPaise: number;
  amountPaise: number;
  /** New tenure for the whole new principal. */
  months: number;
  rateBp: number;
  /** First EMI on the new schedule. */
  firstDueDate: IsoDate;
  nextN: number;
  /** Processing fee (Settings → Fees & charges): 100 bp, minimum ₹250. */
  feeBp: number;
  feeMinPaise: number;
};

export function topUp(t: TopUpInput) {
  if (t.amountPaise <= 0) throw new Error('Enter the top-up amount');
  if (t.months <= 0) throw new Error('Choose the new tenure');
  const principalPaise = t.outstandingPaise + t.amountPaise;
  const emi = emiPaise(principalPaise, t.rateBp, t.months);
  const rows = amortize(principalPaise, t.rateBp, emi, t.firstDueDate, { months: t.months, startN: t.nextN });
  const feePaise = Math.max(t.feeMinPaise, wholeRupees((t.amountPaise * t.feeBp) / 10_000));
  return {
    principalPaise,
    emiPaise: emi,
    feePaise,
    payoutPaise: t.amountPaise - feePaise,
    blockEachPaise: wholeRupees((t.amountPaise * TOP_UP_BLOCK_BP) / 10_000),
    schedule: rows,
    totalInterestPaise: sumInterest(rows),
  };
}

/** Most a member can add as a top-up: the cap, and never past the scheme's maximum (whole ₹1,000s). */
export function topUpLimit(outstandingPaise: number, schemeMaxPaise: number): number {
  const room = Math.min(TOP_UP_CAP_PAISE, schemeMaxPaise - outstandingPaise);
  return Math.max(0, Math.floor(room / 1_000_00) * 1_000_00);
}
