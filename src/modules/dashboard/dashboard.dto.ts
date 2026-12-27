import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { workLimitSchema } from '../limits/limits.dto';

// ── Query parameters ─────────────────────────────────────────────────────────────────────────
export class FlowsQueryDto extends createZodDto(z.object({ range: z.enum(['6m', '1y']).default('6m').describe('6 or 12 complete months before the current month') })) {}

export class RecentTransactionsQueryDto extends createZodDto(
  z.object({
    type: z.enum(['all', 'deposits', 'emis', 'disbursals']).default('all'),
    limit: z.coerce.number().int().min(1).max(50).default(6),
  }),
) {}

export class EmisDueQueryDto extends createZodDto(z.object({ limit: z.coerce.number().int().min(1).max(100).default(6) })) {}

// ── Responses (documented in Swagger; all money in paise) ────────────────────────────────────
const pct = z.number().nullable().describe('Change in %, 1 decimal; null when there is nothing to compare with');
const memberRef = z.object({ memberNo: z.string(), name: z.string() });

export const summarySchema = z.object({
  asOf: z.string().describe('Business date (YYYY-MM-DD, Asia/Kolkata)'),
  members: z.object({ total: z.number().int(), newThisMonth: z.number().int(), changePct: pct }),
  loans: z.object({ outstandingPaise: z.number().int(), activeCount: z.number().int(), schemeCount: z.number().int(), changePct: pct }),
  deposits: z.object({
    totalPaise: z.number().int(),
    accountCount: z.number().int(),
    byProduct: z.array(z.object({ product: z.enum(['SB', 'CD', 'RD', 'FD']), label: z.string(), accounts: z.number().int(), balancePaise: z.number().int() })),
    changePct: pct,
  }),
  todaysCollection: z.object({ amountPaise: z.number().int(), receipts: z.number().int(), modes: z.array(z.string()), changePct: pct }),
});
export class DashboardSummaryDto extends createZodDto(summarySchema) {}

export const flowsSchema = z.object({
  range: z.enum(['6m', '1y']),
  months: z.array(z.object({ month: z.string().describe('YYYY-MM'), label: z.string(), collectedPaise: z.number().int(), disbursedPaise: z.number().int() })),
  totals: z.object({
    collectedPaise: z.number().int(),
    previousCollectedPaise: z.number().int(),
    collectedChangePct: pct,
    disbursedPaise: z.number().int(),
    newLoans: z.number().int(),
    efficiencyPct: z.number().nullable().describe('EMI amount paid ÷ EMI amount that fell due in the range'),
    efficiencyTargetPct: z.number(),
  }),
});
export class DashboardFlowsDto extends createZodDto(flowsSchema) {}

export const portfolioSchema = z.object({
  activeLoans: z.number().int(),
  outstandingPaise: z.number().int(),
  buckets: z.array(z.object({ key: z.enum(['regular', 'due_this_week', 'overdue_1_30', 'npa_30_plus']), label: z.string(), count: z.number().int(), outstandingPaise: z.number().int() })),
  atRisk: z.object({ loans: z.number().int(), outstandingPaise: z.number().int(), guarantorsNotNotified: z.number().int() }),
});
export class DashboardPortfolioDto extends createZodDto(portfolioSchema) {}

export const recentTransactionsSchema = z.object({
  date: z.string(),
  totals: z.object({ entries: z.number().int(), amountPaise: z.number().int() }),
  items: z.array(
    z.object({
      id: z.uuid(),
      txnNo: z.string(),
      receiptNo: z.string().nullable(),
      at: z.string().describe('ISO timestamp'),
      member: memberRef.nullable(),
      type: z.string(),
      label: z.string().describe('Screen wording, e.g. "RD Deposit", "EMI Repayment"'),
      mode: z.string(),
      direction: z.enum(['in', 'out']),
      amountPaise: z.number().int(),
      status: z.string(),
      statusLabel: z.string().describe('Received / Processed / Paid out / Partial / Clearing …'),
    }),
  ),
});
export class DashboardRecentTransactionsDto extends createZodDto(recentTransactionsSchema) {}

const emiDueItem = z.object({
  loanNo: z.string(),
  member: memberRef,
  n: z.number().int(),
  of: z.number().int(),
  dueDate: z.string(),
  emiPaise: z.number().int(),
  paidPaise: z.number().int(),
  status: z.enum(['late', 'due_today', 'paid']),
  daysLate: z.number().int(),
});
export const emisDueSchema = z.object({ date: z.string(), count: z.number().int(), expectedPaise: z.number().int(), items: z.array(emiDueItem) });
export class DashboardEmisDueDto extends createZodDto(emisDueSchema) {}

const amountCount = z.object({ amountPaise: z.number().int(), entries: z.number().int() });
export const myCounterSchema = z.object({
  date: z.string(),
  staff: z.object({ fullName: z.string(), counterLabel: z.string().nullable(), branchName: z.string() }),
  collected: z.object({ amountPaise: z.number().int(), receipts: z.number().int() }),
  paidOut: amountCount,
  byType: z.object({ deposit: amountCount, emi: amountCount, withdrawal: amountCount, fee: amountCount }),
  emisDue: z.object({ count: z.number().int(), collected: z.number().int(), pending: z.number().int(), items: z.array(emiDueItem) }),
  kycPending: z.number().int(),
  recentEntries: z.array(z.object({ at: z.string(), member: z.string().nullable(), typeLabel: z.string(), receiptNo: z.string().nullable(), signedAmountPaise: z.number().int() })),
  workLimit: workLimitSchema.nullable().describe("Today's work limit; null for the super admin (no limit)"),
});
export class DashboardMyCounterDto extends createZodDto(myCounterSchema) {}

/** "Reports at a glance" (upstream frontend Dec 2026): the four report figures under the KPIs. */
export const reportsGlanceSchema = z.object({
  dayBook: z.object({
    date: z.string(),
    closingCashPaise: z.number().int().describe('Cash in hand from the cash ledger: opening + in − out today'),
    entries: z.number().int(),
    status: z.enum(['open', 'counted', 'approved']),
    differencePaise: z.number().int().nullable().describe('Counted − expected, once counted (0 = matched)'),
  }),
  overdue: z.object({ loans: z.number().int(), npaLoans: z.number().int(), overduePaise: z.number().int().describe('Unpaid EMIs past their due date'), npaOutstandingPaise: z.number().int() }),
  interest: z.object({ since: z.string().describe('1 April of the financial year'), earnedPaise: z.number().int().describe('Interest earned on loans'), paidOnDepositsPaise: z.number().int() }),
  fdMaturing: z.object({ days: z.number().int(), count: z.number().int(), amountPaise: z.number().int() }),
});
export class DashboardReportsGlanceDto extends createZodDto(reportsGlanceSchema) {}
