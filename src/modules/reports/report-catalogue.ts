/**
 * The report library (PRD §5.26): 16 reports in 4 categories. Each can be **opened** on its screen
 * (`screen`) and/or **downloaded** as CSV (`params` = what the download asks for). Pure data,
 * shared by the API (catalogue, validation) and the unit tests.
 */
export const REPORT_CATEGORIES = ['Daily', 'Loans', 'Deposits & members', 'Accounts & audit'] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export type ParamType = 'date' | 'month_range' | 'member' | 'loan' | 'days';
export type ReportParam = { name: 'date' | 'from' | 'to' | 'memberNo' | 'loanNo' | 'days'; type: ParamType; label: string; required: boolean; options?: number[] };

export type ReportDef = {
  code: string;
  title: string;
  description: string;
  category: ReportCategory;
  /** Frontend route that shows it (Open). */
  screen: string | null;
  /** null = no download from the library (the screen has its own Export). */
  params: ReportParam[] | null;
};

const date: ReportParam = { name: 'date', type: 'date', label: 'Date', required: false };
const asOf: ReportParam = { name: 'date', type: 'date', label: 'As on', required: false };
const range: ReportParam[] = [
  { name: 'from', type: 'date', label: 'From', required: false },
  { name: 'to', type: 'date', label: 'To', required: false },
];

export const REPORTS: ReportDef[] = [
  { code: 'day-book', title: 'Day book', description: 'Every receipt and payment for a day, by voucher', category: 'Daily', screen: '/reports/day-book', params: [date] },
  { code: 'cash-book', title: 'Cash book', description: 'Opening cash, cash in and out, closing balance', category: 'Daily', screen: '/reports/day-book?heads=cash', params: [date] },
  { code: 'staff-collections', title: 'Staff collections', description: "Each staff member's entries against their daily limit", category: 'Daily', screen: '/staff', params: [date] },
  { code: 'receipts-payments', title: 'Receipts & payments', description: 'Totals by account head for any date range', category: 'Daily', screen: null, params: range },
  { code: 'loan-ledger', title: 'Loan ledger', description: 'Full history of one loan, or every loan with its balance', category: 'Loans', screen: '/loans', params: [{ name: 'loanNo', type: 'loan', label: 'Loan (leave empty for all loans)', required: false }] },
  { code: 'overdue-npa', title: 'Overdue & NPA', description: 'Ageing 1–30, 31–90 and 90+ days with guarantors', category: 'Loans', screen: '/loans?tab=overdue', params: [] },
  { code: 'disbursement', title: 'Disbursement register', description: 'Loans issued in a period, with deductions', category: 'Loans', screen: '/loans?tab=active', params: range },
  { code: 'guarantor-exposure', title: 'Guarantor exposure', description: 'Who is guaranteeing what, and funds blocked', category: 'Loans', screen: '/guarantors', params: [] },
  { code: 'fd-maturity', title: 'FD maturity', description: 'Fixed deposits maturing in the next 30, 60 or 90 days', category: 'Deposits & members', screen: '/deposits', params: [{ name: 'days', type: 'days', label: 'Maturing within', required: false, options: [30, 60, 90] }] },
  { code: 'interest-tds', title: 'Interest & TDS', description: 'Interest credited and tax deducted, by member', category: 'Deposits & members', screen: null, params: range },
  { code: 'member-statement', title: 'Member statement', description: 'All accounts and loans of one member', category: 'Deposits & members', screen: '/members', params: [{ name: 'memberNo', type: 'member', label: 'Member', required: true }] },
  { code: 'share-capital', title: 'Share capital register', description: 'Shares held by every member', category: 'Deposits & members', screen: null, params: [] },
  { code: 'trial-balance', title: 'Trial balance', description: 'Balances of every ledger head', category: 'Accounts & audit', screen: null, params: [asOf] },
  { code: 'profit-loss', title: 'Profit & loss', description: 'Income and expenses for the year', category: 'Accounts & audit', screen: null, params: range },
  { code: 'balance-sheet', title: 'Balance sheet', description: 'Assets and liabilities of the society', category: 'Accounts & audit', screen: null, params: [asOf] },
  { code: 'audit-log', title: 'Audit log export', description: 'Every change, approval and reversal with OTP details', category: 'Accounts & audit', screen: '/audit-log', params: null },
];
export const REPORT_CODES = REPORTS.map((r) => r.code) as [string, ...string[]];
export const reportDef = (code: string) => REPORTS.find((r) => r.code === code);

/** Ageing buckets for Overdue & NPA (PRD §9: reports age 1–30 / 31–90 / 90+). */
export function ageingBucket(days: number): '1–30 days' | '31–90 days' | '90+ days' {
  if (days <= 30) return '1–30 days';
  if (days <= 90) return '31–90 days';
  return '90+ days';
}

/** Trial balance side of a head's balance: assets and expenses normally debit, the rest credit. */
export function trialSide(debitPaise: number, creditPaise: number): { debitPaise: number; creditPaise: number } {
  const net = debitPaise - creditPaise;
  return net >= 0 ? { debitPaise: net, creditPaise: 0 } : { debitPaise: 0, creditPaise: -net };
}

/** "trial-balance-2026-11-12.csv", "profit-loss-2026-04-01-to-2026-11-12.csv" */
export function reportFileName(code: string, p: { date?: string; from?: string; to?: string; memberNo?: string; loanNo?: string; days?: number }): string {
  const part = p.memberNo ?? p.loanNo ?? (p.from && p.to ? `${p.from}-to-${p.to}` : p.days ? `${p.days}-days` : p.date) ?? '';
  return `${code}${part ? `-${part}` : ''}.csv`;
}

/** The Indian financial year that contains `date`: 1 April → `date`. */
export function financialYearStart(date: string): string {
  const [y, m] = date.split('-').map(Number);
  return `${m >= 4 ? y : y - 1}-04-01`;
}
