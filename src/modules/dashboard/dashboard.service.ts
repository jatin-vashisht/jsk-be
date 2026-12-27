import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { addDays, daysBetween, monthStart, monthsBack, type IsoDate } from '../../common/dates';
import { DB, type Db } from '../../db/db.module';
import { LimitsService } from '../limits/limits.service';
import { SocietyPolicy } from '../settings/society-policy';
import { counterLabel, parseArray, statusLabel, txnLabel, type TxnRow } from '../cash/txn-labels';

/**
 * Dashboard read model (PRD §5.4). Like Reports, this is a read-only module that aggregates other
 * modules' tables with SQL; it never writes. Definitions (⚖ = assumption logged in TRACKER.md):
 *  - Collection = completed money IN of type deposit / EMI / fee / share (not interest, not transfers).
 *  - Loan outstanding = principal outstanding + unpaid interest on instalments due up to today.
 *  - Overdue days = today − oldest unpaid due date; 1–30 → overdue, >30 → "NPA · 30+".
 */
const n = (v: unknown) => Number(v ?? 0);
/** Overdue more than this many days = NPA (loans-rules NPA_AFTER_DAYS); FDs maturing within this many days. */
const NPA_DAYS = 30;
const FD_DAYS = 30;
const round1 = (v: number) => Math.round(v * 10) / 10;
const changePct = (now: number, before: number) => (before > 0 ? round1(((now - before) / before) * 100) : null);
const COLLECTION = sql`t.status = 'completed' and t.direction = 'in' and t.type in ('deposit', 'emi', 'fee', 'share')`;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PRODUCT_LABEL: Record<string, string> = { SB: 'Savings', CD: 'Compulsory deposit', RD: 'Recurring deposit', FD: 'Fixed deposit', SHARE: 'Share capital' };
const DEPOSIT_PRODUCTS = ['SB', 'CD', 'RD', 'FD'] as const;
const BUCKETS = [
  { key: 'regular', label: 'Regular' },
  { key: 'due_this_week', label: 'Due this week' },
  { key: 'overdue_1_30', label: 'Overdue 1–30 days' },
  { key: 'npa_30_plus', label: 'NPA · 30+ days' },
] as const;
type BucketKey = (typeof BUCKETS)[number]['key'];
const TYPE_FILTER: Record<string, string[] | null> = { all: null, deposits: ['deposit'], emis: ['emi'], disbursals: ['disbursal'] };

@Injectable()
export class DashboardService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
    @Inject(LimitsService) private readonly limits: LimitsService,
  ) {}

  private async rows<T>(query: SQL): Promise<T[]> {
    return (await this.db.execute(query)).rows as T[];
  }

  // ── KPI cards ──────────────────────────────────────────────────────────────────────────────
  async summary() {
    const today = this.clock.today();
    const from = monthStart(today);
    const [members, deposits, depositNet, loans, loanFlows, schemes, collection, lastMonth] = await Promise.all([
      this.rows<{ total: string; new_this_month: string; at_start: string }>(sql`
        select count(*) filter (where status in ('active', 'dormant')) as total,
               count(*) filter (where status in ('active', 'dormant') and joined_on >= ${from}) as new_this_month,
               count(*) filter (where joined_on < ${from} and status not in ('pending_approval', 'rejected')
                                  and (deactivated_on is null or deactivated_on >= ${from})) as at_start
        from members`),
      this.rows<{ product: string; accounts: string; balance: string }>(sql`
        select product, count(*) as accounts, coalesce(sum(balance_paise), 0) as balance
        from accounts where product in ('SB', 'CD', 'RD', 'FD') and status <> 'closed' group by product`),
      this.rows<{ net: string }>(sql`
        select coalesce(sum(case when t.direction = 'in' then t.amount_paise else -t.amount_paise end), 0) as net
        from transactions t join accounts a on a.id = t.account_id
        where a.product in ('SB', 'CD', 'RD', 'FD') and t.status = 'completed' and t.business_date between ${from} and ${today}`),
      this.loanPositions(today),
      this.rows<{ disbursed: string; repaid: string }>(sql`
        select coalesce(sum(t.amount_paise) filter (where t.type = 'disbursal'), 0) as disbursed,
               coalesce((select sum(la.principal_paise) from loan_allocations la join transactions t2 on t2.id = la.txn_id
                         where t2.status = 'completed' and t2.business_date between ${from} and ${today}), 0) as repaid
        from transactions t where t.status = 'completed' and t.business_date between ${from} and ${today}`),
      this.rows<{ count: string }>(sql`select count(*) from loan_schemes where active`),
      this.rows<{ amount: string; receipts: string; modes: string[] | string | null }>(sql`
        select coalesce(sum(t.amount_paise), 0) as amount, count(*) as receipts, array_agg(distinct t.mode order by t.mode) as modes
        from transactions t where ${COLLECTION} and t.business_date = ${today}`),
      this.rows<{ amount: string; days: string }>(sql`
        select coalesce(sum(t.amount_paise), 0) as amount, count(distinct t.business_date) as days
        from transactions t where ${COLLECTION} and t.business_date >= ${monthsBack(today, 1)} and t.business_date < ${from}`),
    ]);

    const m = members[0];
    const byProduct = DEPOSIT_PRODUCTS.flatMap((p) => {
      const row = deposits.find((d) => d.product === p);
      return row ? [{ product: p, label: PRODUCT_LABEL[p], accounts: n(row.accounts), balancePaise: n(row.balance) }] : [];
    });
    const depositTotal = byProduct.reduce((s, p) => s + p.balancePaise, 0);
    const principalNow = loans.reduce((s, l) => s + l.principal, 0);
    const principalAtStart = principalNow - n(loanFlows[0].disbursed) + n(loanFlows[0].repaid);
    const c = collection[0];
    const avgDay = n(lastMonth[0].days) > 0 ? n(lastMonth[0].amount) / n(lastMonth[0].days) : 0;

    return {
      asOf: today,
      members: { total: n(m.total), newThisMonth: n(m.new_this_month), changePct: changePct(n(m.total), n(m.at_start)) },
      loans: { outstandingPaise: loans.reduce((s, l) => s + l.outstanding, 0), activeCount: loans.length, schemeCount: n(schemes[0].count), changePct: changePct(principalNow, principalAtStart) },
      deposits: { totalPaise: depositTotal, accountCount: byProduct.reduce((s, p) => s + p.accounts, 0), byProduct, changePct: changePct(depositTotal, depositTotal - n(depositNet[0].net)) },
      todaysCollection: { amountPaise: n(c.amount), receipts: n(c.receipts), modes: parseArray(c.modes), changePct: avgDay > 0 ? changePct(n(c.amount), avgDay) : null },
    };
  }

  // ── Collections vs disbursements ───────────────────────────────────────────────────────────
  async flows(range: '6m' | '1y') {
    const today = this.clock.today();
    const count = range === '6m' ? 6 : 12;
    const start = monthsBack(today, count);
    const end = monthStart(today);
    const prevStart = monthsBack(today, count * 2);
    const [perMonth, previous, newLoans, efficiency] = await Promise.all([
      this.rows<{ month: string; collected: string; disbursed: string }>(sql`
        select to_char(t.business_date, 'YYYY-MM') as month,
               coalesce(sum(t.amount_paise) filter (where ${COLLECTION}), 0) as collected,
               coalesce(sum(t.amount_paise) filter (where t.type = 'disbursal' and t.status = 'completed'), 0) as disbursed
        from transactions t where t.business_date >= ${start} and t.business_date < ${end} group by 1`),
      this.rows<{ amount: string }>(sql`
        select coalesce(sum(t.amount_paise), 0) as amount from transactions t
        where ${COLLECTION} and t.business_date >= ${prevStart} and t.business_date < ${start}`),
      this.rows<{ count: string }>(sql`select count(*) from loans where issued_on >= ${start} and issued_on < ${end}`),
      this.rows<{ paid: string; due: string }>(sql`
        select coalesce(sum(least(i.paid_paise, i.emi_paise)), 0) as paid, coalesce(sum(i.emi_paise), 0) as due
        from loan_installments i join loans l on l.id = i.loan_id
        where i.due_date >= ${start} and i.due_date < ${end} and l.status in ('active', 'closed', 'foreclosed', 'written_off')`),
    ]);

    const months = Array.from({ length: count }, (_, i) => {
      const first = monthsBack(today, count - i);
      const key = first.slice(0, 7);
      const row = perMonth.find((r) => r.month === key);
      return { month: key, label: `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`, collectedPaise: n(row?.collected), disbursedPaise: n(row?.disbursed) };
    });
    const collected = months.reduce((s, x) => s + x.collectedPaise, 0);
    const prev = n(previous[0].amount);
    const due = n(efficiency[0].due);
    return {
      range,
      months,
      totals: {
        collectedPaise: collected,
        previousCollectedPaise: prev,
        collectedChangePct: changePct(collected, prev),
        disbursedPaise: months.reduce((s, x) => s + x.disbursedPaise, 0),
        newLoans: n(newLoans[0].count),
        efficiencyPct: due > 0 ? round1((n(efficiency[0].paid) / due) * 100) : null,
        efficiencyTargetPct: (await this.policy.collectionTargetBp()) / 100, // Society settings → target
      },
    };
  }

  // ── Loan portfolio health ──────────────────────────────────────────────────────────────────
  /** "Reports at a glance": the same figures as the Day book, Overdue & NPA, Profit & loss and FD maturity reports. */
  async reportsGlance() {
    const today = this.clock.today();
    const [y, m] = today.split('-').map(Number);
    const since = `${m >= 4 ? y : y - 1}-04-01`;
    const [[cash], [book], [od], [interest], [fd]] = await Promise.all([
      this.rows<{ closing: string; entries: string }>(sql`
        select (select coalesce(sum(jl.debit_paise - jl.credit_paise), 0) from journal_lines jl join journal_entries je on je.id = jl.entry_id
                where jl.gl_code = 'CASH' and je.business_date <= ${today}) as closing,
               (select count(*) from transactions where business_date = ${today} and status = 'completed') as entries`),
      this.rows<{ status: 'open' | 'counted' | 'approved'; difference: string | null }>(sql`select status, difference_paise as difference from day_books where business_date = ${today}`),
      this.rows<{ loans: string; npa: string; overdue: string; npa_outstanding: string }>(sql`
        with behind as (
          select l.id, l.principal_outstanding_paise as outstanding, min(i.due_date) as oldest, sum(i.emi_paise - i.paid_paise) as overdue
          from loans l join loan_installments i on i.loan_id = l.id
          where l.status = 'active' and i.paid_paise < i.emi_paise and i.due_date < ${today}
          group by l.id)
        select count(*) as loans, count(*) filter (where ${today}::date - oldest > ${NPA_DAYS}) as npa, coalesce(sum(overdue), 0) as overdue,
               coalesce(sum(outstanding) filter (where ${today}::date - oldest > ${NPA_DAYS}), 0) as npa_outstanding
        from behind`),
      this.rows<{ earned: string; paid: string }>(sql`
        select coalesce(sum(case when jl.gl_code = 'INT_INCOME' then jl.credit_paise - jl.debit_paise end), 0) as earned,
               coalesce(sum(case when jl.gl_code = 'INT_EXPENSE' then jl.debit_paise - jl.credit_paise end), 0) as paid
        from journal_lines jl join journal_entries je on je.id = jl.entry_id
        where jl.gl_code in ('INT_INCOME', 'INT_EXPENSE') and je.business_date between ${since} and ${today}`),
      this.rows<{ count: string; amount: string }>(sql`
        select count(*) as count, coalesce(sum(a.balance_paise), 0) as amount
        from accounts a join account_fd_terms f on f.account_id = a.id
        where a.status = 'active' and f.maturity_date between ${today} and ${addDays(today, FD_DAYS)}`),
    ]);
    return {
      dayBook: { date: today, closingCashPaise: n(cash.closing), entries: n(cash.entries), status: book?.status ?? ('open' as const), differencePaise: book?.difference == null ? null : n(book.difference) },
      overdue: { loans: n(od.loans), npaLoans: n(od.npa), overduePaise: n(od.overdue), npaOutstandingPaise: n(od.npa_outstanding) },
      interest: { since, earnedPaise: n(interest.earned), paidOnDepositsPaise: n(interest.paid) },
      fdMaturing: { days: FD_DAYS, count: n(fd.count), amountPaise: n(fd.amount) },
    };
  }

  async portfolio() {
    const today = this.clock.today();
    const loans = await this.loanPositions(today);
    const buckets = BUCKETS.map((b) => {
      const inBucket = loans.filter((l) => l.bucket === b.key);
      return { ...b, count: inBucket.length, outstandingPaise: inBucket.reduce((s, l) => s + l.outstanding, 0) };
    });
    const npa = loans.filter((l) => l.bucket === 'npa_30_plus');
    let notNotified = 0;
    if (npa.length) {
      const ids = sql.join(
        npa.map((l) => sql`(${l.id}::uuid, ${l.oldestUnpaidDue}::date)`),
        sql`, `,
      );
      const [row] = await this.rows<{ count: string }>(sql`
        with npa(loan_id, since) as (values ${ids})
        select count(*) from loan_guarantors g join npa on npa.loan_id = g.loan_id
        where g.status = 'blocked' and not exists (
          select 1 from guarantor_notices gn where gn.loan_id = g.loan_id and gn.guarantor_member_id = g.guarantor_member_id
            and (gn.sent_at at time zone ${this.clock.timeZone})::date >= npa.since)`);
      notNotified = n(row.count);
    }
    return {
      activeLoans: loans.length,
      outstandingPaise: loans.reduce((s, l) => s + l.outstanding, 0),
      buckets,
      atRisk: { loans: npa.length, outstandingPaise: npa.reduce((s, l) => s + l.outstanding, 0), guarantorsNotNotified: notNotified },
    };
  }

  /** One row per active loan: principal, outstanding (principal + unpaid due interest) and health bucket. */
  private async loanPositions(today: IsoDate) {
    const rows = await this.rows<{ id: string; principal: string; unpaid_interest: string | null; oldest_unpaid_due: string | null; next_due: string | null }>(sql`
      with inst as (
        select i.loan_id,
               min(i.due_date) filter (where i.due_date <= ${today} and i.paid_paise < i.emi_paise) as oldest_unpaid_due,
               min(i.due_date) filter (where i.due_date >= ${today} and i.paid_paise < i.emi_paise) as next_due,
               sum(greatest(i.interest_paise - i.paid_paise, 0)) filter (where i.due_date <= ${today} and i.paid_paise < i.emi_paise) as unpaid_interest
        from loan_installments i group by i.loan_id)
      select l.id, l.principal_outstanding_paise as principal, inst.unpaid_interest,
             to_char(inst.oldest_unpaid_due, 'YYYY-MM-DD') as oldest_unpaid_due, to_char(inst.next_due, 'YYYY-MM-DD') as next_due
      from loans l left join inst on inst.loan_id = l.id
      where l.status = 'active'`);
    const weekEnd = addDays(today, 7);
    return rows.map((r) => {
      const overdueDays = r.oldest_unpaid_due ? daysBetween(r.oldest_unpaid_due, today) : 0;
      const bucket: BucketKey =
        overdueDays > 30 ? 'npa_30_plus' : overdueDays >= 1 ? 'overdue_1_30' : r.oldest_unpaid_due || (r.next_due && r.next_due < weekEnd) ? 'due_this_week' : 'regular';
      return { id: r.id, principal: n(r.principal), outstanding: n(r.principal) + n(r.unpaid_interest), bucket, oldestUnpaidDue: r.oldest_unpaid_due };
    });
  }

  // ── Today's transactions ───────────────────────────────────────────────────────────────────
  async recentTransactions(type: keyof typeof TYPE_FILTER, limit: number) {
    const today = this.clock.today();
    const types = TYPE_FILTER[type];
    const typeClause = types ? sql`and t.type in (${sql.join(types.map((x) => sql`${x}`), sql`, `)})` : sql``;
    const [items, totals] = await Promise.all([
      this.rows<TxnRow>(sql`${this.txnSelect()} where t.business_date = ${today} ${typeClause} order by t.posted_at desc, t.txn_no desc limit ${limit}`),
      this.rows<{ entries: string; amount: string }>(sql`select count(*) as entries, coalesce(sum(amount_paise), 0) as amount from transactions where business_date = ${today}`),
    ]);
    return {
      date: today,
      totals: { entries: n(totals[0].entries), amountPaise: n(totals[0].amount) },
      items: items.map((r) => ({
        id: r.id,
        txnNo: r.txn_no,
        receiptNo: r.receipt_no,
        at: new Date(r.posted_at).toISOString(),
        member: r.member_no ? { memberNo: r.member_no, name: r.full_name ?? '' } : null,
        type: r.type,
        label: txnLabel(r),
        mode: r.mode,
        direction: r.direction,
        amountPaise: n(r.amount_paise),
        status: r.status,
        statusLabel: statusLabel(r),
      })),
    };
  }

  private txnSelect() {
    return sql`
      select t.id, t.txn_no, t.receipt_no, t.posted_at, t.type, t.mode, t.direction, t.amount_paise, t.status,
             m.member_no, m.full_name, a.product, l.loan_no, l.emi_paise as loan_emi_paise
      from transactions t
        left join members m on m.id = t.member_id
        left join accounts a on a.id = t.account_id
        left join loans l on l.id = t.loan_id`;
  }

  // ── EMIs due ───────────────────────────────────────────────────────────────────────────────
  async emisDue(limit: number, branchId?: string) {
    const today = this.clock.today();
    const branchClause = branchId ? sql`and l.branch_id = ${branchId}` : sql``;
    const rows = await this.rows<{ n: number; due_date: string; emi_paise: string; paid_paise: string; loan_no: string; tenure_months: number; member_no: string; full_name: string }>(sql`
      select i.n, to_char(i.due_date, 'YYYY-MM-DD') as due_date, i.emi_paise, i.paid_paise, l.loan_no, l.tenure_months, m.member_no, m.full_name
      from loan_installments i join loans l on l.id = i.loan_id join members m on m.id = l.member_id
      where l.status = 'active' ${branchClause}
        and (i.due_date = ${today} or (i.due_date >= ${addDays(today, -7)} and i.due_date < ${today} and i.paid_paise < i.emi_paise))`);
    const items = rows
      .map((r) => {
        const daysLate = daysBetween(r.due_date, today);
        const paid = n(r.paid_paise) >= n(r.emi_paise);
        return {
          loanNo: r.loan_no,
          member: { memberNo: r.member_no, name: r.full_name },
          n: n(r.n),
          of: n(r.tenure_months),
          dueDate: r.due_date,
          emiPaise: n(r.emi_paise),
          paidPaise: n(r.paid_paise),
          status: (daysLate > 0 ? 'late' : paid ? 'paid' : 'due_today') as 'late' | 'paid' | 'due_today',
          daysLate,
        };
      })
      .sort((a, b) => rank(a) - rank(b) || b.daysLate - a.daysLate || a.loanNo.localeCompare(b.loanNo));
    return { date: today, count: items.length, expectedPaise: items.reduce((s, i) => s + i.emiPaise, 0), all: items, items: items.slice(0, limit) };
  }

  // ── The signed-in cashier's own day ────────────────────────────────────────────────────────
  async myCounter(auth: AuthContext) {
    const today = this.clock.today();
    const me = auth.staff.id;
    const [byType, recent, kyc, emis] = await Promise.all([
      this.rows<{ type: string; direction: string; entries: string; amount: string }>(sql`
        select t.type, t.direction, count(*) as entries, coalesce(sum(t.amount_paise), 0) as amount
        from transactions t where t.posted_by_staff_id = ${me} and t.business_date = ${today} and t.status = 'completed'
        group by t.type, t.direction`),
      this.rows<TxnRow>(sql`${this.txnSelect()} where t.posted_by_staff_id = ${me} and t.business_date = ${today} order by t.posted_at desc limit 6`),
      this.rows<{ count: string }>(sql`
        select count(*) from members where branch_id = ${auth.staff.branchId} and kyc_status = 'pending' and status in ('pending_approval', 'active', 'dormant')`),
      this.emisDue(6, auth.staff.branchId),
    ]);
    const of = (type: string) => {
      const r = byType.filter((x) => x.type === type);
      return { amountPaise: r.reduce((s, x) => s + n(x.amount), 0), entries: r.reduce((s, x) => s + n(x.entries), 0) };
    };
    const collectedTypes = ['deposit', 'emi', 'fee', 'share'];
    const inRows = byType.filter((x) => x.direction === 'in' && collectedTypes.includes(x.type));
    const outRows = byType.filter((x) => x.direction === 'out');
    const paidCount = emis.all.filter((e) => e.status === 'paid').length;
    return {
      date: today,
      staff: { fullName: auth.staff.fullName, counterLabel: auth.staff.counterLabel, branchName: auth.staff.branchName },
      collected: { amountPaise: inRows.reduce((s, x) => s + n(x.amount), 0), receipts: inRows.reduce((s, x) => s + n(x.entries), 0) },
      paidOut: { amountPaise: outRows.reduce((s, x) => s + n(x.amount), 0), entries: outRows.reduce((s, x) => s + n(x.entries), 0) },
      byType: { deposit: of('deposit'), emi: of('emi'), withdrawal: of('withdrawal'), fee: of('fee') },
      emisDue: { count: emis.count, collected: paidCount, pending: emis.count - paidCount, items: emis.items },
      kycPending: n(kyc[0].count),
      recentEntries: recent.map((r) => ({
        at: new Date(r.posted_at).toISOString(),
        member: r.full_name,
        typeLabel: counterLabel(r),
        receiptNo: r.receipt_no,
        signedAmountPaise: r.direction === 'out' ? -n(r.amount_paise) : n(r.amount_paise),
      })),
      workLimit: await this.limits.workLimit(auth),
    };
  }
}

function rank(i: { status: string }) {
  return i.status === 'late' ? 0 : i.status === 'due_today' ? 1 : 2;
}
