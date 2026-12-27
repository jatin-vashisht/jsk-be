import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { Clock } from '../../common/clock';
import { toCsv } from '../../common/csv';
import { addDays, addMonths, formatDate, type IsoDate } from '../../common/dates';
import { Errors } from '../../common/errors';
import { DB, type Db } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { schedule } from './emi';
import { LoanChangesService } from './loan-changes.service';
import { blockPerGuarantor, firstDueDate, loanHealth, type LoanHealth } from './loans-rules';
import { LoansService } from './loans.service';

/** `pending` = block pending + pending approval (the register's "Pending approval" tab). */
export const LOAN_TABS = ['all', 'draft', 'pending', 'block_pending', 'pending_approval', 'ready_to_issue', 'active', 'overdue', 'closed', 'rejected'] as const;
export type LoanListQuery = { tab: (typeof LOAN_TABS)[number]; scheme?: string; issued: 'any' | 'year' | '30d'; q?: string; page: number; pageSize: number };

type Row = {
  id: string;
  loan_no: string;
  status: string;
  principal: string;
  emi: string;
  outstanding: string;
  rate_bp: number;
  tenure: number;
  applied_on: string;
  issued_on: string | null;
  closed_on: string | null;
  member_no: string;
  full_name: string;
  mobile: string;
  scheme_code: string;
  scheme_name: string;
  oldest_unpaid: string | null;
  next_due: string | null;
  overdue_paise: string | null;
  emis_paid: number;
};

const n = (v: unknown) => Number(v ?? 0);
const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
const STAGE_LABEL: Record<string, string> = {
  draft: 'Draft',
  block_pending: 'Block pending',
  pending_approval: 'Pending approval',
  ready_to_issue: 'Ready to issue',
  rejected: 'Rejected',
  foreclosed: 'Foreclosed',
  written_off: 'Written off',
};

/** "Regular", "Due this week", "Overdue 12 days", "NPA · 45 days", "Closed 3 Nov 2026", "Pending approval"… */
export function loanStatusLabel(status: string, health: LoanHealth | null, closedOn: string | null) {
  if (status === 'active' && health) {
    return health.status === 'npa' ? `NPA · ${health.daysOverdue} days` : health.status === 'overdue' ? `Overdue ${health.daysOverdue} day${health.daysOverdue === 1 ? '' : 's'}` : health.status === 'due_soon' ? 'Due this week' : 'Regular';
  }
  if (status === 'closed') return `Closed ${formatDate(closedOn!)}`;
  return STAGE_LABEL[status];
}

/** Loan register, KPIs and the loan detail page (PRD §5.12, §5.15). */
@Injectable()
export class LoansReadService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LoansService) private readonly loans: LoansService,
    @Inject(LoanChangesService) private readonly changes: LoanChangesService,
  ) {}

  private async rows<T>(q: SQL): Promise<T[]> {
    return (await this.db.execute(q)).rows as T[];
  }

  private select(today: IsoDate, extra: SQL = sql``) {
    return sql`
      select ${extra} l.id, l.loan_no, l.status, l.principal_paise as principal, l.emi_paise as emi, l.principal_outstanding_paise as outstanding, l.rate_bp, l.tenure_months as tenure,
             l.applied_on::text as applied_on, l.issued_on::text as issued_on, l.closed_on::text as closed_on,
             m.member_no, m.full_name, m.mobile, s.code as scheme_code, s.name as scheme_name,
             i.oldest_unpaid::text as oldest_unpaid, i.next_due::text as next_due, i.overdue_paise, coalesce(i.emis_paid, 0)::int as emis_paid
      from loans l
      join members m on m.id = l.member_id
      join loan_schemes s on s.id = l.scheme_id
      left join lateral (
        select min(due_date) filter (where paid_paise < emi_paise and due_date <= ${today}) as oldest_unpaid,
               min(due_date) filter (where paid_paise < emi_paise) as next_due,
               sum(emi_paise - paid_paise) filter (where paid_paise < emi_paise and due_date < ${today}) as overdue_paise,
               count(*) filter (where paid_paise >= emi_paise) as emis_paid
        from loan_installments where loan_id = l.id
      ) i on true`;
  }

  private item(r: Row, today: IsoDate) {
    const health = r.status === 'active' ? loanHealth(r.oldest_unpaid, r.next_due, today) : null;
    return {
      loanNo: r.loan_no,
      borrower: { memberNo: r.member_no, fullName: r.full_name, mobile: r.mobile },
      scheme: { code: r.scheme_code, name: r.scheme_name },
      amountPaise: n(r.principal),
      emiPaise: n(r.emi),
      rateBp: r.rate_bp,
      tenureMonths: r.tenure,
      outstandingPaise: n(r.outstanding),
      nextDue: r.status === 'active' ? r.next_due : null,
      emisPaid: r.emis_paid,
      overduePaise: n(r.overdue_paise),
      status: r.status,
      statusLabel: loanStatusLabel(r.status, health, r.closed_on),
      health,
      appliedOn: r.applied_on,
      issuedOn: r.issued_on,
      closedOn: r.closed_on,
    };
  }

  private where(q: Omit<LoanListQuery, 'page' | 'pageSize'>, today: IsoDate) {
    const conds: SQL[] = [sql`true`];
    if (q.tab === 'closed') conds.push(sql`l.status in ('closed', 'foreclosed', 'written_off')`);
    else if (q.tab === 'pending') conds.push(sql`l.status in ('block_pending', 'pending_approval')`);
    else if (q.tab === 'overdue') conds.push(sql`l.status = 'active' and i.oldest_unpaid < ${today}`);
    else if (q.tab !== 'all') conds.push(sql`l.status = ${q.tab}`);
    if (q.scheme) conds.push(sql`s.code = ${q.scheme}`);
    if (q.issued === 'year') conds.push(sql`l.issued_on >= ${`${today.slice(0, 4)}-01-01`}`);
    if (q.issued === '30d') conds.push(sql`l.issued_on >= ${addDays(today, -29)}`);
    if (q.q) {
      const p = like(q.q);
      conds.push(sql`(l.loan_no ilike ${p} or m.full_name ilike ${p} or m.member_no ilike ${p} or m.mobile like ${p})`);
    }
    return sql.join(conds, sql` and `);
  }

  async list(q: LoanListQuery) {
    const today = this.clock.today();
    const where = this.where(q, today);
    const [rows, [{ total }]] = await Promise.all([
      this.rows<Row>(sql`${this.select(today)} where ${where} order by l.applied_on desc, l.loan_no desc limit ${q.pageSize} offset ${(q.page - 1) * q.pageSize}`),
      this.rows<{ total: number }>(sql`select count(*)::int as total from (${this.select(today)} where ${where}) x`),
    ]);
    return { items: rows.map((r) => this.item(r, today)), page: q.page, pageSize: q.pageSize, total };
  }

  /** The filtered register as CSV (every row, not one page). */
  async exportCsv(q: Omit<LoanListQuery, 'page' | 'pageSize'>) {
    const today = this.clock.today();
    const rows = await this.rows<Row>(sql`${this.select(today)} where ${this.where(q, today)} order by l.applied_on desc, l.loan_no desc`);
    const r = (p: number) => p / 100;
    return {
      filename: `loans-${today}.csv`,
      csv: toCsv([
        ['Loan no.', 'Member ID', 'Borrower', 'Scheme', 'Amount (₹)', 'Rate %', 'Tenure (months)', 'EMI (₹)', 'Outstanding (₹)', 'Next due', 'Status'],
        ...rows.map((row) => this.item(row, today)).map((i) => [i.loanNo, i.borrower.memberNo, i.borrower.fullName, i.scheme.name, r(i.amountPaise), i.rateBp / 100, i.tenureMonths, r(i.emiPaise), r(i.outstandingPaise), i.nextDue, i.statusLabel]),
      ]),
    };
  }

  /** Register KPIs and the portfolio-health bar. */
  async stats() {
    const today = this.clock.today();
    const rows = await this.rows<Row>(sql`${this.select(today)} where l.status in ('active', 'pending_approval', 'ready_to_issue')`);
    const items = rows.map((r) => this.item(r, today));
    const of = (s: string) => items.filter((i) => i.status === s);
    const active = of('active');
    const late = active.filter((i) => i.health!.status === 'overdue' || i.health!.status === 'npa');
    const sum = (xs: typeof items, k: 'amountPaise' | 'outstandingPaise') => xs.reduce((s, i) => s + i[k], 0);
    const count = (h: string) => active.filter((i) => i.health!.status === h).length;
    const amount = (h: string) => sum(active.filter((i) => i.health!.status === h), 'outstandingPaise');
    const [t] = await this.rows<Record<'all' | 'draft' | 'block_pending' | 'pending_approval' | 'ready_to_issue' | 'active' | 'closed' | 'rejected', number>>(sql`
      select count(*)::int as "all", count(*) filter (where status = 'draft')::int as draft, count(*) filter (where status = 'block_pending')::int as block_pending,
             count(*) filter (where status = 'pending_approval')::int as pending_approval, count(*) filter (where status = 'ready_to_issue')::int as ready_to_issue,
             count(*) filter (where status = 'active')::int as active, count(*) filter (where status in ('closed', 'foreclosed', 'written_off'))::int as closed,
             count(*) filter (where status = 'rejected')::int as rejected
      from loans`);
    return {
      outstanding: { count: active.length, paise: sum(active, 'outstandingPaise') },
      pendingApproval: { count: of('pending_approval').length, paise: sum(of('pending_approval'), 'amountPaise') },
      readyToIssue: { count: of('ready_to_issue').length, paise: sum(of('ready_to_issue'), 'amountPaise') },
      overdue: { count: late.length, paise: late.reduce((s, i) => s + i.overduePaise, 0), npa: count('npa') },
      health: { regular: count('regular'), dueSoon: count('due_soon'), overdue: count('overdue'), npa: count('npa') },
      healthPaise: { regular: amount('regular'), dueSoon: amount('due_soon'), overdue: amount('overdue'), npa: amount('npa') },
      tabs: { ...t, pending: t.block_pending + t.pending_approval, overdue: late.length },
    };
  }

  async detail(loanNo: string) {
    const today = this.clock.today();
    const extra = sql`l.purpose, l.emi_day, l.approved_on::text as approved_on, l.decision_reason, l.payout_mode, l.fee_paise as fee, l.shares_paise as shares, l.net_paid_paise as net,
      (select full_name from staff where id = l.approved_by_staff_id) as approver, (select full_name from staff where id = l.issued_by_staff_id) as issuer,`;
    const [r] = await this.rows<Row & { purpose: string; emi_day: number; approved_on: string | null; approver: string | null; issuer: string | null; decision_reason: string | null; payout_mode: string | null; fee: string; shares: string; net: string }>(
      sql`${this.select(today, extra)} where l.loan_no = ${loanNo.toUpperCase()}`,
    );
    if (!r) throw Errors.notFound('Loan');
    const base = this.item(r, today);
    const [quote, inst, guarantors, liens, savings, activity, changes] = await Promise.all([
      this.loans.quoteFor(n(r.principal), r.rate_bp, r.tenure),
      this.rows<{ n: number; due_date: string; emi: string; principal: string; interest: string; paid: string; paid_on: string | null }>(
        sql`select n, due_date::text as due_date, emi_paise as emi, principal_paise as principal, interest_paise as interest, paid_paise as paid, paid_on::text as paid_on from loan_installments where loan_id = ${r.id} order by n`,
      ),
      this.rows<{ member_no: string; full_name: string; required: string; status: string; member_id: string }>(
        sql`select m.member_no, m.full_name, g.required_block_paise as required, g.status, m.id as member_id from loan_guarantors g join members m on m.id = g.guarantor_member_id where g.loan_id = ${r.id} order by m.member_no`,
      ),
      this.rows<{ member_id: string; account_no: string; amount: string; status: string }>(
        sql`select l.guarantor_member_id as member_id, a.account_no, l.amount_paise as amount, l.status from account_liens l join accounts a on a.id = l.account_id where l.loan_id = ${r.id} order by a.account_no`,
      ),
      this.rows<{ account_no: string; balance: string }>(
        sql`select a.account_no, a.balance_paise as balance from accounts a join members m on m.id = a.member_id where m.member_no = ${r.member_no} and a.product = 'SB' and a.status = 'active' limit 1`,
      ),
      this.audit.forRecord('loan', r.loan_no, 50),
      this.changes.changesOf(r.id),
    ]);
    // Before issue the schedule is projected from today; after issue it is the fixed one.
    const projected = inst.length === 0;
    const rows = projected
      ? schedule(n(r.principal), r.rate_bp, r.tenure, firstDueDate(today, r.emi_day)).map((s) => ({ ...s, paidPaise: 0, status: 'projected' as const }))
      : inst.map((i) => {
          const paid = n(i.paid);
          const emi = n(i.emi);
          return {
            n: i.n,
            dueDate: i.due_date,
            emiPaise: emi,
            principalPaise: n(i.principal),
            interestPaise: n(i.interest),
            balanceAfterPaise: 0,
            paidPaise: paid,
            status: paid >= emi ? ('paid' as const) : i.due_date < today ? ('overdue' as const) : i.due_date === base.nextDue ? ('next_due' as const) : ('upcoming' as const),
          };
        });
    if (!projected) {
      // Backwards from ₹0 after the last EMI: before row n, add its principal; a part-payment made just before
      // row n raised the balance before it, an approved top-up lowered it.
      const steps = new Map<number, number>();
      for (const c of await this.changes.stepsOf(r.id)) steps.set(c.nextN, (steps.get(c.nextN) ?? 0) + c.deltaPaise);
      let balance = 0;
      for (const s of [...rows].reverse()) {
        s.balanceAfterPaise = balance;
        balance += s.principalPaise + (steps.get(s.n) ?? 0);
      }
    }
    return {
      ...base,
      purpose: r.purpose,
      emiDay: r.emi_day,
      approvedOn: r.approved_on,
      approvedBy: r.approver,
      issuedBy: r.issuer,
      decisionReason: r.decision_reason,
      payoutMode: r.payout_mode,
      quote,
      deducted: r.issued_on ? { feePaise: n(r.fee), sharesPaise: n(r.shares), netPaise: n(r.net) } : null,
      blockPerGuarantorPaise: blockPerGuarantor(n(r.principal)),
      borrowerSavings: savings[0] ? { accountNo: savings[0].account_no, balancePaise: n(savings[0].balance) } : null,
      guarantors: guarantors.map((g) => {
        const mine = liens.filter((l) => l.member_id === g.member_id);
        return {
          memberNo: g.member_no,
          fullName: g.full_name,
          requiredPaise: n(g.required),
          blockedPaise: mine.filter((l) => l.status === 'active').reduce((s, l) => s + n(l.amount), 0),
          status: g.status,
          blocks: mine.map((l) => ({ accountNo: l.account_no, amountPaise: n(l.amount), status: l.status })),
        };
      }),
      schedule: rows,
      endsOn: inst.length ? inst[inst.length - 1].due_date : r.issued_on ? addMonths(firstDueDate(r.issued_on, r.emi_day), r.tenure - 1) : null,
      changes,
      activity: [...activity].reverse().map((a) => ({ action: a.action, at: a.at.toISOString(), by: a.actorName, reason: a.reason })),
    };
  }
}
