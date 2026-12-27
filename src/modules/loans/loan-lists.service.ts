import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { toCsv } from '../../common/csv';
import { addMonths, daysBetween, monthStart, type IsoDate } from '../../common/dates';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { SocietyPolicy } from '../settings/society-policy';
import { lateFeeOwed, loanHealth } from './loans-rules';
import { guarantorNotices, loanOverdueAlerts } from './loans.schema';
import { loanStatusLabel } from './loans-read.service';

const n = (v: unknown) => Number(v ?? 0);
const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
const RANK = { npa: 3, overdue: 2, block_pending: 1, regular: 0 } as const;
type GStatus = keyof typeof RANK;

/** Repayments (PRD §5.21), the guarantors register (§5.11) and the recovery list (§5.22). */
@Injectable()
export class LoanListsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
  ) {}

  private async rows<T>(q: SQL): Promise<T[]> {
    return (await this.db.execute(q)).rows as T[];
  }

  // ── Repayments ──────────────────────────────────────────────────────────────────────────────
  async repayments(tab: 'due' | 'overdue' | 'received', q?: string) {
    const [main, ...others] = await Promise.all([this.repaymentRows(tab, q), ...(['due', 'overdue', 'received'] as const).filter((t) => t !== tab).map(async (t) => [t, (await this.repaymentRows(t, q)).items.length] as const)]);
    return { ...main, counts: { [tab]: main.items.length, ...Object.fromEntries(others) } as Record<'due' | 'overdue' | 'received', number> };
  }

  private async repaymentRows(tab: 'due' | 'overdue' | 'received', q?: string) {
    const today = this.clock.today();
    const from = monthStart(today);
    const to = addMonths(from, 1);
    const search = q ? sql`and (l.loan_no ilike ${like(q)} or m.full_name ilike ${like(q)} or m.member_no ilike ${like(q)})` : sql``;
    type R = { loan_no: string; member_no: string; full_name: string; mobile: string; n: number; tenure: number; due_date: string; amount: string; paid: string; received_on: string | null; receipt_no: string | null; mode: string | null; fee_paid: string };
    const rows =
      tab === 'received'
        ? await this.rows<R>(sql`
            select l.loan_no, m.member_no, m.full_name, m.mobile, a.n, l.tenure_months as tenure, i.due_date::text as due_date, t.amount_paise as amount, t.amount_paise as paid,
                   t.business_date::text as received_on, t.receipt_no, t.mode, 0 as fee_paid
            from transactions t join loans l on l.id = t.loan_id join members m on m.id = l.member_id
            join lateral (select min(installment_n) as n from loan_allocations where txn_id = t.id) a on true
            left join loan_installments i on i.loan_id = l.id and i.n = a.n
            where t.type = 'emi' and t.status = 'completed' and t.business_date >= ${from} and t.business_date < ${to} ${search}
            order by t.posted_at desc`)
        : await this.rows<R>(sql`
            select l.loan_no, m.member_no, m.full_name, m.mobile, i.n, l.tenure_months as tenure, i.due_date::text as due_date, i.emi_paise as amount, i.paid_paise as paid,
                   null as received_on, null as receipt_no, null as mode,
                   (select coalesce(sum(a.late_fee_paise), 0) from loan_allocations a join transactions t on t.id = a.txn_id
                     where a.loan_id = l.id and a.installment_n = i.n and t.status = 'completed') as fee_paid
            from loan_installments i join loans l on l.id = i.loan_id join members m on m.id = l.member_id
            where l.status = 'active' and i.paid_paise < i.emi_paise
              and ${tab === 'overdue' ? sql`i.due_date < ${today}` : sql`i.due_date >= ${today} and i.due_date < ${to}`} ${search}
            order by i.due_date, l.loan_no`);
    const fees = await this.policy.loanFees();
    const items = rows.map((r) => ({
      loanNo: r.loan_no,
      borrower: { memberNo: r.member_no, fullName: r.full_name, mobile: r.mobile },
      emiNo: r.n,
      of: r.tenure,
      dueOn: r.due_date,
      amountPaise: n(r.amount),
      paidPaise: n(r.paid),
      // The one-off late fee due with this EMI if it is paid today (0 inside the grace window, or once paid).
      lateFeePaise: tab === 'received' ? 0 : lateFeeOwed({ n: r.n, dueDate: r.due_date, emiPaise: n(r.amount), principalPaise: 0, interestPaise: 0, paidPaise: n(r.paid), lateFeePaidPaise: n(r.fee_paid) }, today, fees),
      status: tab === 'received' ? 'received' : tab === 'overdue' ? 'overdue' : n(r.paid) > 0 ? 'part_paid' : 'due',
      daysOverdue: tab === 'overdue' ? daysBetween(r.due_date, today) : 0,
      receivedOn: r.received_on,
      receiptNo: r.receipt_no,
      mode: r.mode,
    }));
    return { tab, month: from.slice(0, 7), items, totalPaise: items.reduce((s, i) => s + i.amountPaise, 0) };
  }

  async repaymentsCsv(tab: 'due' | 'overdue' | 'received', q?: string) {
    const r = await this.repaymentRows(tab, q);
    const STATUS = { due: 'Due', part_paid: 'Part paid', overdue: 'Overdue', received: 'Received' } as const;
    return {
      filename: `repayments-${tab}-${r.month}.csv`,
      csv: toCsv([
        ['Borrower', 'Member A/c', 'Loan', 'EMI', 'Due on', 'Amount (₹)', 'Status'],
        ...r.items.map((i) => [i.borrower.fullName, i.borrower.memberNo, i.loanNo, `${i.emiNo} of ${i.of}`, i.dueOn, i.amountPaise / 100, STATUS[i.status as keyof typeof STATUS]]),
      ]),
    };
  }

  // ── Guarantors ──────────────────────────────────────────────────────────────────────────────
  /** Every running guarantee with its loan's health and the last notice since the loan fell behind. */
  private async guarantees() {
    const today = this.clock.today();
    const rows = await this.rows<{
      loan_id: string; loan_no: string; loan_status: string; principal: string; required: string; borrower: string; scheme: string;
      member_id: string; member_no: string; full_name: string; mobile: string; blocked: string; oldest_unpaid: string | null; next_due: string | null; notified: string | null;
    }>(sql`
      select l.id as loan_id, l.loan_no, l.status as loan_status, l.principal_paise as principal, g.required_block_paise as required, b.full_name as borrower, s.code as scheme,
             gm.id as member_id, gm.member_no, gm.full_name, gm.mobile,
             (select coalesce(sum(amount_paise), 0) from account_liens x where x.loan_id = l.id and x.guarantor_member_id = gm.id and x.status = 'active') as blocked,
             i.oldest_unpaid::text as oldest_unpaid, i.next_due::text as next_due,
             (select max(sent_at)::date::text from guarantor_notices gn where gn.loan_id = l.id and gn.guarantor_member_id = gm.id
                and (gn.sent_at at time zone ${this.clock.timeZone})::date >= coalesce(i.oldest_unpaid, '1900-01-01')) as notified
      from loan_guarantors g join loans l on l.id = g.loan_id join members gm on gm.id = g.guarantor_member_id join members b on b.id = l.member_id
      join loan_schemes s on s.id = l.scheme_id
      left join lateral (select min(due_date) filter (where paid_paise < emi_paise and due_date <= ${today}) as oldest_unpaid,
                                min(due_date) filter (where paid_paise < emi_paise) as next_due from loan_installments where loan_id = l.id) i on true
      where l.status in ('block_pending', 'pending_approval', 'ready_to_issue', 'active') and g.status in ('proposed', 'blocked')
      order by gm.member_no, l.loan_no`);
    return rows.map((r) => {
      const h = r.loan_status === 'active' ? loanHealth(r.oldest_unpaid, r.next_due, today) : null;
      const status: GStatus = r.loan_status === 'block_pending' ? 'block_pending' : h && (h.status === 'npa' || h.status === 'overdue') ? h.status : 'regular';
      return { ...r, status, daysOverdue: h?.daysOverdue ?? 0 };
    });
  }

  async guarantors(tab: 'all' | 'overdue' | 'not_notified' | 'block_pending', scheme?: string, q?: string) {
    const all = await this.guarantees();
    const byMember = new Map<string, typeof all>();
    for (const g of all) byMember.set(g.member_id, [...(byMember.get(g.member_id) ?? []), g]);
    let items = [...byMember.values()].map((gs) => {
      const worst = [...gs].sort((a, b) => RANK[b.status] - RANK[a.status] || b.daysOverdue - a.daysOverdue)[0];
      return {
        memberNo: gs[0].member_no,
        fullName: gs[0].full_name,
        mobile: gs[0].mobile,
        guaranteesInUse: gs.length,
        maxGuarantees: 3,
        loans: gs.map((g) => ({ loanNo: g.loan_no, borrower: g.borrower, scheme: g.scheme, status: g.status })),
        guaranteedPaise: gs.reduce((s, g) => s + n(g.principal), 0),
        blockedPaise: gs.reduce((s, g) => s + n(g.blocked), 0),
        pendingPaise: gs.filter((g) => g.loan_status === 'block_pending').reduce((s, g) => s + n(g.required) - n(g.blocked), 0),
        status: worst.status,
        daysOverdue: worst.daysOverdue,
        notifiedOn: worst.notified,
        schemes: gs.map((g) => g.scheme),
        toNotify: gs.some((g) => g.status === 'npa' && !g.notified),
        search: [gs[0].full_name, gs[0].member_no, ...gs.flatMap((g) => [g.loan_no, g.borrower])].join(' ').toLowerCase(),
      };
    });
    if (scheme) items = items.filter((i) => i.schemes.includes(scheme));
    if (q) items = items.filter((i) => i.search.includes(q.toLowerCase()));
    // Tabs match any of the guarantor's loans, not just the worst one.
    const inTab = {
      all: () => true,
      overdue: (i: (typeof items)[number]) => i.loans.some((l) => l.status === 'overdue' || l.status === 'npa'),
      not_notified: (i: (typeof items)[number]) => i.toNotify,
      block_pending: (i: (typeof items)[number]) => i.loans.some((l) => l.status === 'block_pending'),
    };
    const counts = { all: items.length, overdue: items.filter(inTab.overdue).length, not_notified: items.filter(inTab.not_notified).length, block_pending: items.filter(inTab.block_pending).length };
    items = items.filter(inTab[tab]);
    return { items: items.map(({ schemes: _s, search: _q, toNotify: _n, ...i }) => i), total: items.length, counts };
  }

  async guarantorStats() {
    const all = await this.guarantees();
    const [liens] = await this.rows<{ paise: string; accounts: number }>(sql`select coalesce(sum(amount_paise), 0) as paise, count(distinct account_id)::int as accounts from account_liens where status = 'active'`);
    return {
      guarantors: new Set(all.map((g) => g.member_id)).size,
      runningGuarantees: all.length,
      fundsBlocked: { paise: n(liens.paise), accounts: liens.accounts },
      toNotify: all.filter((g) => g.status === 'npa' && !g.notified).length,
    };
  }

  /** "Notify all": notices to the guarantors of NPA loans who haven't been told since it fell behind. Letters for now (SMS: module 12). */
  async notify(auth: AuthContext, meta: { ip?: string | null; userAgent?: string | null; sessionId?: string | null }) {
    const due = (await this.guarantees()).filter((g) => g.status === 'npa' && !g.notified);
    if (due.length) {
      await this.db.insert(guarantorNotices).values(due.map((g) => ({ loanId: g.loan_id, guarantorMemberId: g.member_id, channel: 'letter' as const, sentAt: this.clock.now() })));
      await this.audit.record({
        action: 'guarantors.notified',
        module: 'loans',
        actor: { type: 'staff', id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleName },
        after: { guarantors: due.length, loans: [...new Set(due.map((g) => g.loan_no))] },
        request: meta,
      });
    }
    return { notified: due.length, loans: new Set(due.map((g) => g.loan_id)).size };
  }

  /**
   * The daily overdue scan (module 12 job, PRD §6.10 "Guarantor alert at 30 days overdue"): running
   * loans now `days`+ days behind that haven't been announced for this time they fell behind, and —
   * when the society switch is on — a printed-letter notice for each of their guarantors not yet told.
   */
  async overdueScan(tx: DbOrTx, days: number, letters: boolean) {
    const behind = (await this.guarantees()).filter((g) => g.loan_status === 'active' && g.oldest_unpaid && g.daysOverdue >= days);
    const loans = new Map<string, { loanNo: string; memberName: string; daysOverdue: number; oldest: string }>();
    for (const g of behind) loans.set(g.loan_id, { loanNo: g.loan_no, memberName: g.borrower, daysOverdue: g.daysOverdue, oldest: g.oldest_unpaid! });
    const fresh: { loanNo: string; memberName: string; daysOverdue: number }[] = [];
    for (const [loanId, l] of loans) {
      const added = await tx.insert(loanOverdueAlerts).values({ loanId, oldestDueDate: l.oldest, alertedAt: this.clock.now() }).onConflictDoNothing().returning({ loanId: loanOverdueAlerts.loanId });
      if (added.length) fresh.push({ loanNo: l.loanNo, memberName: l.memberName, daysOverdue: l.daysOverdue });
    }
    const due = letters ? behind.filter((g) => !g.notified) : [];
    if (due.length) {
      await tx.insert(guarantorNotices).values(due.map((g) => ({ loanId: g.loan_id, guarantorMemberId: g.member_id, channel: 'letter' as const, sentAt: this.clock.now() })));
      await this.audit.record(
        {
          action: 'guarantors.notified',
          module: 'loans',
          actor: { type: 'system', name: 'Daily overdue scan' },
          after: { guarantors: due.length, loans: [...new Set(due.map((g) => g.loan_no))], channel: 'letter', automatic: true },
        },
        tx,
      );
    }
    return { loans: fresh.sort((a, b) => b.daysOverdue - a.daysOverdue), letters: due.length };
  }

  // ── Recovery list ───────────────────────────────────────────────────────────────────────────
  async recovery() {
    const today: IsoDate = this.clock.today();
    const rows = await this.rows<{ id: string; loan_no: string; member_no: string; full_name: string; mobile: string; outstanding: string; overdue: string; oldest_unpaid: string; next_due: string | null }>(sql`
      select l.id, l.loan_no, m.member_no, m.full_name, m.mobile, l.principal_outstanding_paise as outstanding, i.overdue, i.oldest_unpaid::text as oldest_unpaid, i.next_due::text as next_due
      from loans l join members m on m.id = l.member_id
      join lateral (select min(due_date) filter (where paid_paise < emi_paise and due_date < ${today}) as oldest_unpaid,
                           min(due_date) filter (where paid_paise < emi_paise) as next_due,
                           sum(emi_paise - paid_paise) filter (where paid_paise < emi_paise and due_date < ${today}) as overdue
                    from loan_installments where loan_id = l.id) i on true
      where l.status = 'active' and i.oldest_unpaid is not null
      order by i.oldest_unpaid, l.loan_no`);
    const guarantors = rows.length
      ? await this.rows<{ loan_id: string; member_no: string; full_name: string; mobile: string }>(sql`
          select g.loan_id, m.member_no, m.full_name, m.mobile from loan_guarantors g join members m on m.id = g.guarantor_member_id
          where g.loan_id in (${sql.join(rows.map((r) => sql`${r.id}`), sql`, `)}) order by m.member_no`)
      : [];
    return {
      items: rows.map((r) => {
        const h = loanHealth(r.oldest_unpaid, r.next_due, today);
        return {
          loanNo: r.loan_no,
          borrower: { memberNo: r.member_no, fullName: r.full_name, mobile: r.mobile },
          overdueSince: r.oldest_unpaid,
          daysOverdue: h.daysOverdue,
          outstandingPaise: n(r.outstanding),
          overduePaise: n(r.overdue),
          statusLabel: loanStatusLabel('active', h, null),
          guarantors: guarantors.filter((g) => g.loan_id === r.id).map((g) => ({ memberNo: g.member_no, fullName: g.full_name, mobile: g.mobile })),
          location: null, // ⚖ how and when a location is recorded is open (PRD §5.22)
        };
      }),
    };
  }
}
