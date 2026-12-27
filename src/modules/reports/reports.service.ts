import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { desc, eq, sql, type SQL } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { toCsv } from '../../common/csv';
import { addDays, formatDateTime, type IsoDate } from '../../common/dates';
import { AppError, Errors, FieldErrors } from '../../common/errors';
import type { RequestMeta } from '../../common/request-meta';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { DAY_HEADS, headOf } from '../daybook/daybook-rules';
import { DayBookService } from '../daybook/daybook.service';
import { FilesService } from '../files/files.service';
import { LoanListsService } from '../loans/loan-lists.service';
import { LoanServicingService } from '../loans/loan-servicing.service';
import { loanStatusLabel } from '../loans/loans-read.service';
import { loanHealth } from '../loans/loans-rules';
import { ageingBucket, financialYearStart, REPORT_CATEGORIES, reportDef, reportFileName, REPORTS, trialSide } from './report-catalogue';
import { reportRuns } from './reports.schema';

export type ReportParams = { date?: string; from?: string; to?: string; memberNo?: string; loanNo?: string; days?: number };
type Cell = string | number | null | undefined;
type Table = { header: string[]; rows: Cell[][] };

const n = (v: unknown) => Number(v ?? 0);
const r = (paise: unknown) => n(paise) / 100; // CSVs carry rupees, like the screens' exports
const MOVED = sql`('completed', 'reversed')`;

/**
 * Reports & exports (PRD §5.26, §12; DEC-12). Each download is generated here as CSV, stored as a file
 * (S3 `exports/`), recorded in `report_runs` (the library's "Last run") and in the audit log. Reports
 * read across tables with SQL (allowed for reporting modules, AGENTS.md); money from the ledger.
 */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(DayBookService) private readonly dayBook: DayBookService,
    @Inject(LoanListsService) private readonly loanLists: LoanListsService,
    @Inject(LoanServicingService) private readonly servicing: LoanServicingService,
  ) {}

  private async rows<T>(q: SQL, tx: DbOrTx = this.db): Promise<T[]> {
    return (await tx.execute(q)).rows as T[];
  }

  // ── The library ─────────────────────────────────────────────────────────────────────────────
  async catalogue() {
    const last = await this.rows<{ code: string; created_at: Date; rows: number; file_id: string | null; by: string | null }>(sql`
      select distinct on (rr.code) rr.code, rr.created_at, rr.row_count as rows, rr.file_id, s.full_name as by
      from report_runs rr left join staff s on s.id = rr.requested_by_staff_id
      where rr.status = 'done' order by rr.code, rr.created_at desc, rr.id desc`);
    const tz = this.clock.timeZone;
    return {
      categories: [...REPORT_CATEGORIES],
      reports: REPORTS.map((d) => {
        const l = last.find((x) => x.code === d.code);
        return {
          ...d,
          downloadable: d.params !== null,
          lastRun: l ? { at: formatDateTime(new Date(l.created_at), tz), by: l.by, rows: n(l.rows), url: l.file_id ? `/api/v1/files/${l.file_id}/content` : null } : null,
        };
      }),
    };
  }

  async history(code: string | undefined, page: number, pageSize: number) {
    const where = code ? eq(reportRuns.code, code) : undefined;
    const [items, [count]] = await Promise.all([
      this.db
        .select({ run: reportRuns, by: sql<string | null>`(select full_name from staff s where s.id = ${reportRuns.requestedByStaffId})` })
        .from(reportRuns)
        .where(where)
        .orderBy(desc(reportRuns.createdAt), desc(reportRuns.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ n: sql<number>`count(*)` }).from(reportRuns).where(where),
    ]);
    return { items: items.map((i) => this.runView(i.run, i.by)), total: n(count.n), page, pageSize };
  }

  private runView(run: typeof reportRuns.$inferSelect, by: string | null) {
    return {
      id: run.id,
      code: run.code,
      title: reportDef(run.code)?.title ?? run.code,
      params: run.params as ReportParams,
      status: run.status,
      rows: run.rowCount,
      fileName: run.fileName,
      url: run.fileId ? `/api/v1/files/${run.fileId}/content` : null,
      error: run.error,
      createdAt: run.createdAt.toISOString(),
      at: formatDateTime(run.createdAt, this.clock.timeZone),
      by,
    };
  }

  // ── Running one ─────────────────────────────────────────────────────────────────────────────
  /** Generates the CSV, stores it, records the run and the export (audit). */
  async run(code: string, input: ReportParams, auth: AuthContext, meta: RequestMeta) {
    const def = reportDef(code);
    if (!def) throw Errors.notFound('Report');
    if (def.params === null) throw new AppError(HttpStatus.BAD_REQUEST, 'REPORT_SCREEN_ONLY', `${def.title} is exported from its own screen.`);
    const p = this.normalise(def.code, input);
    const missing = def.params.filter((x) => x.required && !p[x.name]);
    if (missing.length) throw new FieldErrors(Object.fromEntries(missing.map((m) => [m.name, `Choose the ${m.label.toLowerCase()}`])));
    const table = await this.build(def.code, p, auth);
    const csv = toCsv([table.header, ...table.rows]);
    const fileName = reportFileName(def.code, p);
    const run = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(reportRuns)
        .values({ code: def.code, params: p, status: 'done', rowCount: table.rows.length, fileName, requestedByStaffId: auth.staff.id, createdAt: this.clock.now(), finishedAt: this.clock.now() })
        .returning();
      const file = await this.files.saveGenerated(tx, { buffer: Buffer.from(csv, 'utf8'), name: fileName, ownerId: row.id, staffId: auth.staff.id });
      const [done] = await tx.update(reportRuns).set({ fileId: file.id }).where(eq(reportRuns.id, row.id)).returning();
      await this.audit.record(
        {
          action: 'report.exported',
          module: 'reports',
          actor: { type: 'staff', id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleCode },
          record: { type: 'report', id: def.code },
          after: { params: p, rows: table.rows.length, fileName },
          request: meta,
        },
        tx,
      );
      return done;
    });
    return this.runView(run, auth.staff.fullName);
  }

  /** Defaults: today; ranges from the start of the financial year; FD maturity 30 days. */
  private normalise(code: string, p: ReportParams): ReportParams {
    const today = this.clock.today();
    const out: ReportParams = {};
    const def = reportDef(code)!;
    for (const param of def.params ?? []) {
      if (param.name === 'date') out.date = p.date ?? today;
      if (param.name === 'from') out.from = p.from ?? financialYearStart(p.to ?? today);
      if (param.name === 'to') out.to = p.to ?? today;
      if (param.name === 'days') out.days = p.days ?? 30;
      if (param.name === 'memberNo' && p.memberNo) out.memberNo = p.memberNo;
      if (param.name === 'loanNo' && p.loanNo) out.loanNo = p.loanNo;
    }
    if (out.date && out.date > today) throw new FieldErrors({ date: "That day hasn't come yet" });
    if (out.from && out.to && out.from > out.to) throw new FieldErrors({ to: 'The end date is before the start date' });
    return out;
  }

  private async build(code: string, p: ReportParams, auth: AuthContext): Promise<Table> {
    switch (code) {
      case 'day-book':
      case 'cash-book':
        return this.dayBookTable(p.date!, code === 'cash-book', auth);
      case 'staff-collections':
        return this.staffCollections(p.date!);
      case 'receipts-payments':
        return this.receiptsPayments(p.from!, p.to!);
      case 'loan-ledger':
        return p.loanNo ? this.loanStatement(p.loanNo) : this.loanLedger();
      case 'overdue-npa':
        return this.overdue();
      case 'disbursement':
        return this.disbursements(p.from!, p.to!);
      case 'guarantor-exposure':
        return this.guarantors();
      case 'fd-maturity':
        return this.fdMaturity(p.days!);
      case 'interest-tds':
        return this.interest(p.from!, p.to!);
      case 'member-statement':
        return this.memberStatement(p.memberNo!);
      case 'share-capital':
        return this.shareCapital();
      case 'trial-balance':
        return this.trialBalance(p.date!);
      case 'profit-loss':
        return this.profitLoss(p.from!, p.to!);
      case 'balance-sheet':
        return this.balanceSheet(p.date!);
      default:
        throw Errors.notFound('Report');
    }
  }

  // ── The reports ─────────────────────────────────────────────────────────────────────────────
  private async dayBookTable(date: IsoDate, cashOnly: boolean, auth: AuthContext): Promise<Table> {
    const b = await this.dayBook.get({ date, cashOnly }, auth);
    return {
      header: ['Time', 'Voucher', 'Member ID', 'Member', 'Head', 'Detail', 'Mode', 'Receipt (₹)', 'Payment (₹)', 'Staff', 'Branch'],
      rows: [
        ['', '', '', '', 'Opening cash', '', '', r(b.cash.openingPaise), '', '', ''],
        ...b.entries.map((e) => [e.time, e.voucher, e.member?.memberNo, e.member?.fullName, e.head, e.detail, e.mode, e.receiptPaise ? r(e.receiptPaise) : '', e.paymentPaise ? r(e.paymentPaise) : '', e.staff?.fullName, e.branch.name]),
        ['', '', '', '', 'Closing cash', b.cash.countedPaise != null ? 'counted' : 'expected', '', '', r(b.cash.countedPaise ?? b.cash.expectedClosingPaise), '', ''],
      ],
    };
  }

  private async staffCollections(date: IsoDate): Promise<Table> {
    const rows = await this.rows<{ staff_no: string; full_name: string; role_code: string; entries: string; cash_in: string; cash_out: string; other_in: string; other_out: string; limit_paise: string | null; used_paise: string | null }>(sql`
      select s.staff_no, s.full_name, s.role_code, count(t.id) as entries,
             coalesce(sum(t.amount_paise) filter (where t.mode = 'cash' and t.direction = 'in'), 0) as cash_in,
             coalesce(sum(t.amount_paise) filter (where t.mode = 'cash' and t.direction = 'out'), 0) as cash_out,
             coalesce(sum(t.amount_paise) filter (where t.mode <> 'cash' and t.direction = 'in'), 0) as other_in,
             coalesce(sum(t.amount_paise) filter (where t.mode <> 'cash' and t.direction = 'out'), 0) as other_out,
             max(l.limit_paise) as limit_paise, max(l.used_paise) as used_paise
      from staff s
      left join transactions t on t.posted_by_staff_id = s.id and t.business_date = ${date} and t.status in ${MOVED}
      left join staff_daily_limits l on l.staff_id = s.id and l.business_date = ${date}
      where s.status = 'active'
      group by s.id having count(t.id) > 0 or max(l.limit_paise) is not null
      order by s.staff_no`);
    return {
      header: ['Staff ID', 'Name', 'Role', 'Entries', 'Cash in (₹)', 'Cash out (₹)', 'Other in (₹)', 'Other out (₹)', 'Daily limit (₹)', 'Limit used (₹)'],
      rows: rows.map((x) => [x.staff_no, x.full_name, x.role_code, n(x.entries), r(x.cash_in), r(x.cash_out), r(x.other_in), r(x.other_out), x.limit_paise == null ? '' : r(x.limit_paise), x.used_paise == null ? '' : r(x.used_paise)]),
    };
  }

  private async receiptsPayments(from: IsoDate, to: IsoDate): Promise<Table> {
    const rows = await this.rows<{ type: string; product: string | null; orig_type: string | null; orig_product: string | null; direction: string; mode: string; paise: string; c: string }>(sql`
      select t.type, a.product, o.type as orig_type, oa.product as orig_product, t.direction, t.mode, sum(t.amount_paise) as paise, count(*) as c
      from transactions t
      left join accounts a on a.id = t.account_id
      left join transactions o on o.id = t.reversal_of_txn_id
      left join accounts oa on oa.id = o.account_id
      where t.business_date between ${from} and ${to} and t.status in ${MOVED}
      group by 1, 2, 3, 4, 5, 6`);
    const totals = new Map(DAY_HEADS.map((h) => [h, { rin: 0, nin: 0, rout: 0, nout: 0, cashIn: 0, cashOut: 0 }]));
    for (const x of rows) {
      const head = headOf({ type: x.type, product: x.product, original: x.orig_type ? { type: x.orig_type, product: x.orig_product } : null });
      const t = totals.get(head)!;
      if (x.direction === 'in') {
        t.rin += n(x.paise);
        t.nin += n(x.c);
        if (x.mode === 'cash') t.cashIn += n(x.paise);
      } else {
        t.rout += n(x.paise);
        t.nout += n(x.c);
        if (x.mode === 'cash') t.cashOut += n(x.paise);
      }
    }
    const list = [...totals.entries()];
    const sum = (f: (t: { rin: number; nin: number; rout: number; nout: number; cashIn: number; cashOut: number }) => number) => list.reduce((s, [, t]) => s + f(t), 0);
    return {
      header: ['Head', 'Receipts (₹)', 'Receipt entries', 'Payments (₹)', 'Payment entries', 'Of which cash in (₹)', 'Of which cash out (₹)'],
      rows: [...list.map(([h, t]) => [h, r(t.rin), t.nin, r(t.rout), t.nout, r(t.cashIn), r(t.cashOut)]), ['Total', r(sum((t) => t.rin)), sum((t) => t.nin), r(sum((t) => t.rout)), sum((t) => t.nout), r(sum((t) => t.cashIn)), r(sum((t) => t.cashOut))]],
    };
  }

  private async loanStatement(loanNo: string): Promise<Table> {
    const { csv } = await this.servicing.statementCsv(loanNo);
    const [header, ...rows] = csv.trim().split('\n').map((line) => parseCsvLine(line));
    return { header, rows };
  }

  /**
   * Loan ledger (upstream frontend Dec 2026, /reports/loan-ledger): every issued loan with what has come back so far —
   * principal through EMIs, part-payments, interest and late fees — and what is still outstanding.
   */
  async loanLedgerRows(scheme?: string) {
    const today = this.clock.today();
    const rows = await this.rows<{
      loan_no: string; member_no: string; full_name: string; scheme_code: string; scheme: string; status: string; principal: string; outstanding: string;
      emis_paid: string; emis_total: string; prin: string; interest: string; late_fee: string; part_paid: string; top_ups: string; issued_on: string | null; closed_on: string | null;
      oldest_unpaid: string | null; next_due: string | null;
    }>(sql`
      select l.loan_no, m.member_no, m.full_name, s.code as scheme_code, s.name as scheme, l.status, l.principal_paise as principal, l.principal_outstanding_paise as outstanding,
             i.emis_paid, i.emis_total, i.oldest_unpaid::text as oldest_unpaid, i.next_due::text as next_due,
             coalesce(a.prin, 0) as prin, coalesce(a.interest, 0) as interest, coalesce(a.late_fee, 0) as late_fee,
             (select coalesce(sum(t.amount_paise), 0) from transactions t where t.loan_id = l.id and t.type = 'part_payment' and t.status = 'completed') as part_paid,
             (select coalesce(sum(c.amount_paise), 0) from loan_changes c where c.loan_id = l.id and c.kind = 'top_up' and c.status = 'approved') as top_ups,
             l.issued_on::text as issued_on, l.closed_on::text as closed_on
      from loans l join members m on m.id = l.member_id join loan_schemes s on s.id = l.scheme_id
      left join lateral (select count(*) filter (where paid_paise >= emi_paise) as emis_paid, count(*) as emis_total,
                                min(due_date) filter (where paid_paise < emi_paise and due_date <= ${today}) as oldest_unpaid,
                                min(due_date) filter (where paid_paise < emi_paise) as next_due
                         from loan_installments where loan_id = l.id) i on true
      left join lateral (select sum(x.principal_paise) as prin, sum(x.interest_paise) as interest, sum(x.late_fee_paise) as late_fee
                         from loan_allocations x join transactions t on t.id = x.txn_id where x.loan_id = l.id and t.status = 'completed') a on true
      where l.status in ('active', 'closed', 'foreclosed') ${scheme ? sql`and s.code = ${scheme.toUpperCase()}` : sql``}
      order by l.loan_no`);
    const items = rows.map((x) => ({
      loanNo: x.loan_no,
      borrower: { memberNo: x.member_no, fullName: x.full_name },
      scheme: { code: x.scheme_code, name: x.scheme },
      status: x.status,
      statusLabel: loanStatusLabel(x.status, x.status === 'active' ? loanHealth(x.oldest_unpaid, x.next_due, today) : null, x.closed_on),
      issuedOn: x.issued_on,
      closedOn: x.closed_on,
      sanctionedPaise: n(x.principal),
      topUpsPaise: n(x.top_ups),
      emisPaid: n(x.emis_paid),
      emisTotal: n(x.emis_total),
      principalRepaidPaise: n(x.prin),
      partPaidPaise: n(x.part_paid),
      interestPaise: n(x.interest),
      lateFeePaise: n(x.late_fee),
      outstandingPaise: n(x.outstanding),
    }));
    const sum = (k: 'sanctionedPaise' | 'topUpsPaise' | 'principalRepaidPaise' | 'partPaidPaise' | 'interestPaise' | 'lateFeePaise' | 'outstandingPaise') => items.reduce((t, i) => t + i[k], 0);
    return {
      items,
      totals: { sanctionedPaise: sum('sanctionedPaise'), topUpsPaise: sum('topUpsPaise'), principalRepaidPaise: sum('principalRepaidPaise'), partPaidPaise: sum('partPaidPaise'), interestPaise: sum('interestPaise'), lateFeePaise: sum('lateFeePaise'), outstandingPaise: sum('outstandingPaise') },
    };
  }

  private async loanLedger(): Promise<Table> {
    const { items } = await this.loanLedgerRows();
    return {
      header: ['Loan', 'Account no.', 'Member', 'Scheme', 'Status', 'Issued on', 'Sanctioned (₹)', 'Of which top-ups (₹)', 'EMIs paid', 'EMIs', 'Principal repaid (₹)', 'Part-payments (₹)', 'Interest received (₹)', 'Late fees (₹)', 'Outstanding (₹)', 'Closed on'],
      rows: items.map((x) => [x.loanNo, x.borrower.memberNo, x.borrower.fullName, x.scheme.name, x.statusLabel, x.issuedOn, r(x.sanctionedPaise), r(x.topUpsPaise), x.emisPaid, x.emisTotal, r(x.principalRepaidPaise), r(x.partPaidPaise), r(x.interestPaise), r(x.lateFeePaise), r(x.outstandingPaise), x.closedOn]),
    };
  }

  private async overdue(): Promise<Table> {
    const { items } = await this.loanLists.recovery();
    return {
      header: ['Loan', 'Member ID', 'Borrower', 'Mobile', 'Overdue since', 'Days overdue', 'Ageing', 'Status', 'Overdue (₹)', 'Principal outstanding (₹)', 'Guarantors'],
      rows: items.map((i) => [
        i.loanNo,
        i.borrower.memberNo,
        i.borrower.fullName,
        i.borrower.mobile,
        i.overdueSince,
        i.daysOverdue,
        ageingBucket(i.daysOverdue),
        i.statusLabel,
        r(i.overduePaise),
        r(i.outstandingPaise),
        i.guarantors.map((g) => `${g.fullName} (${g.memberNo})`).join('; '),
      ]),
    };
  }

  private async disbursements(from: IsoDate, to: IsoDate): Promise<Table> {
    const rows = await this.rows<{ loan_no: string; member_no: string; full_name: string; scheme: string; issued_on: string; principal: string; fee: string; shares: string; net: string; mode: string | null; tenure: number; rate_bp: number }>(sql`
      select l.loan_no, m.member_no, m.full_name, s.name as scheme, l.issued_on::text as issued_on, l.principal_paise as principal, l.fee_paise as fee, l.shares_paise as shares,
             l.net_paid_paise as net, l.payout_mode as mode, l.tenure_months as tenure, l.rate_bp
      from loans l join members m on m.id = l.member_id join loan_schemes s on s.id = l.scheme_id
      where l.issued_on between ${from} and ${to} order by l.issued_on, l.loan_no`);
    return {
      header: ['Loan', 'Member ID', 'Member', 'Scheme', 'Issued on', 'Principal (₹)', 'Processing fee (₹)', 'Shares (₹)', 'Paid out (₹)', 'Paid by', 'Tenure (months)', 'Rate %'],
      rows: rows.map((x) => [x.loan_no, x.member_no, x.full_name, x.scheme, x.issued_on, r(x.principal), r(x.fee), r(x.shares), r(x.net), x.mode, x.tenure, x.rate_bp / 100]),
    };
  }

  private async guarantors(): Promise<Table> {
    const g = await this.loanLists.guarantors('all');
    return {
      header: ['Member ID', 'Guarantor', 'Mobile', 'Guarantees in use', 'Loans', 'Guaranteed (₹)', 'Blocked (₹)', 'Status', 'Days overdue', 'Last notice'],
      rows: g.items.map((i) => [i.memberNo, i.fullName, i.mobile, `${i.guaranteesInUse} of ${i.maxGuarantees}`, i.loans.map((l) => `${l.loanNo} (${l.borrower})`).join('; '), r(i.guaranteedPaise), r(i.blockedPaise), i.status, i.daysOverdue || '', i.notifiedOn ?? '']),
    };
  }

  private async fdMaturity(days: number): Promise<Table> {
    const today = this.clock.today();
    const rows = await this.rows<{ account_no: string; member_no: string; full_name: string; principal: string; balance: string; rate_bp: number; opened_on: string; maturity: string; instruction: string }>(sql`
      select a.account_no, m.member_no, m.full_name, f.principal_paise as principal, a.balance_paise as balance, a.rate_bp, a.opened_on::text as opened_on, f.maturity_date::text as maturity, f.maturity_instruction as instruction
      from account_fd_terms f join accounts a on a.id = f.account_id join members m on m.id = a.member_id
      where a.status = 'active' and f.maturity_date between ${today} and ${addDays(today, days)} order by f.maturity_date, a.account_no`);
    const INSTR: Record<string, string> = { renew: 'Renew', payout_sb: 'Pay to savings', payout_bank: 'Pay to bank' };
    return {
      header: ['FD', 'Member ID', 'Member', 'Opened on', 'Principal (₹)', 'Balance (₹)', 'Rate %', 'Matures on', 'At maturity'],
      rows: rows.map((x) => [x.account_no, x.member_no, x.full_name, x.opened_on, r(x.principal), r(x.balance), x.rate_bp / 100, x.maturity, INSTR[x.instruction] ?? x.instruction]),
    };
  }

  private async interest(from: IsoDate, to: IsoDate): Promise<Table> {
    const rows = await this.rows<{ member_no: string; full_name: string; paise: string; c: string }>(sql`
      select m.member_no, m.full_name, sum(t.amount_paise) as paise, count(*) as c
      from transactions t join members m on m.id = t.member_id
      where t.type = 'interest' and t.status = 'completed' and t.business_date between ${from} and ${to}
      group by m.member_no, m.full_name order by m.member_no`);
    return {
      header: ['Member ID', 'Member', 'Interest credited (₹)', 'Credits', 'TDS deducted (₹)', 'Form 15G/H'],
      rows: rows.map((x) => [x.member_no, x.full_name, r(x.paise), n(x.c), 0, 'Not recorded']),
    };
  }

  private async memberStatement(memberNo: string): Promise<Table> {
    const [m] = await this.rows<{ id: string; member_no: string; full_name: string }>(sql`select id, member_no, full_name from members where member_no = ${memberNo.toUpperCase()}`);
    if (!m) throw new FieldErrors({ memberNo: `No member ${memberNo}` });
    const accounts = await this.rows<{ account_no: string; product: string; status: string; balance: string; blocked: string; rate_bp: number; opened_on: string }>(
      sql`select account_no, product, status, balance_paise as balance, blocked_paise as blocked, rate_bp, opened_on::text as opened_on from accounts where member_id = ${m.id} order by product, account_no`,
    );
    const loans = await this.rows<{ loan_no: string; status: string; principal: string; outstanding: string; rate_bp: number; issued_on: string | null }>(
      sql`select loan_no, status, principal_paise as principal, principal_outstanding_paise as outstanding, rate_bp, issued_on::text as issued_on from loans where member_id = ${m.id} and status <> 'draft' order by loan_no`,
    );
    return {
      header: ['Member ID', 'Member', 'Kind', 'Number', 'Status', 'Opened / issued', 'Rate %', 'Balance or principal (₹)', 'Blocked or outstanding (₹)'],
      rows: [
        ...accounts.map((a) => [m.member_no, m.full_name, a.product, a.account_no, a.status, a.opened_on, a.rate_bp / 100, r(a.balance), r(a.blocked)]),
        ...loans.map((l) => [m.member_no, m.full_name, 'LOAN', l.loan_no, l.status, l.issued_on, l.rate_bp / 100, r(l.principal), r(l.outstanding)]),
      ],
    };
  }

  private async shareCapital(): Promise<Table> {
    const [{ value }] = await this.rows<{ value: string }>(sql`select share_value_paise as value from society_settings limit 1`);
    const rows = await this.rows<{ member_no: string; full_name: string; account_no: string; balance: string; status: string }>(sql`
      select m.member_no, m.full_name, a.account_no, a.balance_paise as balance, m.status from accounts a join members m on m.id = a.member_id
      where a.product = 'SHARE' and a.status = 'active' and a.balance_paise > 0 order by m.member_no`);
    const total = rows.reduce((s, x) => s + n(x.balance), 0);
    return {
      header: ['Member ID', 'Member', 'Member status', 'Share account', 'Shares', 'Value (₹)'],
      rows: [...rows.map((x) => [x.member_no, x.full_name, x.status, x.account_no, Math.floor(n(x.balance) / n(value)), r(x.balance)]), ['Total', '', '', '', Math.floor(total / n(value)), r(total)]],
    };
  }

  private async headBalances(where: SQL) {
    return this.rows<{ code: string; name: string; type: string; dr: string; cr: string }>(sql`
      select g.code, g.name, g.type, coalesce(b.dr, 0) as dr, coalesce(b.cr, 0) as cr
      from gl_heads g
      left join (select jl.gl_code, sum(jl.debit_paise) as dr, sum(jl.credit_paise) as cr
                 from journal_lines jl join journal_entries je on je.id = jl.entry_id where ${where} group by jl.gl_code) b on b.gl_code = g.code
      order by g.sort_order, g.code`);
  }

  private async trialBalance(asOf: IsoDate): Promise<Table> {
    const heads = await this.headBalances(sql`je.business_date <= ${asOf}`);
    const lines = heads.map((h) => ({ h, ...trialSide(n(h.dr), n(h.cr)) }));
    const dr = lines.reduce((s, l) => s + l.debitPaise, 0);
    const cr = lines.reduce((s, l) => s + l.creditPaise, 0);
    return {
      header: ['Code', 'Ledger head', 'Type', 'Debit (₹)', 'Credit (₹)'],
      rows: [...lines.map((l) => [l.h.code, l.h.name, l.h.type, l.debitPaise ? r(l.debitPaise) : '', l.creditPaise ? r(l.creditPaise) : '']), ['', 'Total', '', r(dr), r(cr)]],
    };
  }

  private async profitLoss(from: IsoDate, to: IsoDate): Promise<Table> {
    const heads = await this.headBalances(sql`je.business_date between ${from} and ${to}`);
    const income = heads.filter((h) => h.type === 'income').map((h) => ({ h, paise: n(h.cr) - n(h.dr) }));
    const expense = heads.filter((h) => h.type === 'expense').map((h) => ({ h, paise: n(h.dr) - n(h.cr) }));
    const ti = income.reduce((s, x) => s + x.paise, 0);
    const te = expense.reduce((s, x) => s + x.paise, 0);
    return {
      header: ['Section', 'Head', 'Amount (₹)'],
      rows: [
        ...income.map((x) => ['Income', x.h.name, r(x.paise)]),
        ['Income', 'Total income', r(ti)],
        ...expense.map((x) => ['Expenses', x.h.name, r(x.paise)]),
        ['Expenses', 'Total expenses', r(te)],
        ['Result', ti >= te ? 'Net surplus' : 'Net deficit', r(ti - te)],
      ],
    };
  }

  private async balanceSheet(asOf: IsoDate): Promise<Table> {
    const heads = await this.headBalances(sql`je.business_date <= ${asOf}`);
    const assets = heads.filter((h) => h.type === 'asset').map((h) => ({ h, paise: n(h.dr) - n(h.cr) }));
    const liabilities = heads.filter((h) => h.type === 'liability' || h.type === 'equity').map((h) => ({ h, paise: n(h.cr) - n(h.dr) }));
    const surplus = heads.filter((h) => h.type === 'income').reduce((s, h) => s + n(h.cr) - n(h.dr), 0) - heads.filter((h) => h.type === 'expense').reduce((s, h) => s + n(h.dr) - n(h.cr), 0);
    const ta = assets.reduce((s, x) => s + x.paise, 0);
    const tl = liabilities.reduce((s, x) => s + x.paise, 0) + surplus;
    return {
      header: ['Side', 'Head', 'Amount (₹)'],
      rows: [
        ...liabilities.map((x) => ['Liabilities & capital', x.h.name, r(x.paise)]),
        ['Liabilities & capital', 'Surplus (income − expenses to date)', r(surplus)],
        ['Liabilities & capital', 'Total', r(tl)],
        ...assets.map((x) => ['Assets', x.h.name, r(x.paise)]),
        ['Assets', 'Total', r(ta)],
      ],
    };
  }
}

/** Reads one line of our own CSV back into cells (quoted cells may contain commas). */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}
