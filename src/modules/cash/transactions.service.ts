import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { toCsv } from '../../common/csv';
import { addDays, formatDateTime } from '../../common/dates';
import { Errors } from '../../common/errors';
import { DB, type Db } from '../../db/db.module';
import { ROLES } from '../access/permissions';
import { AuditService } from '../audit/audit.service';
import type { PostingMeta } from './posting.service';
import { statusLabel, txnLabel } from './txn-labels';

export const REGISTER_PERIODS = ['today', '7d', '30d', 'all'] as const;
export const REGISTER_TYPES = ['all', 'deposit', 'withdrawal', 'emi', 'part_payment', 'disbursal', 'share', 'fee', 'interest', 'transfer', 'closure_payout', 'reversal'] as const;
export const REGISTER_MODES = ['all', 'cash', 'upi', 'cheque', 'neft', 'transfer', 'auto_debit', 'system'] as const;
export const REGISTER_STATUSES = ['all', 'completed', 'pending', 'failed', 'reversed'] as const;

export type RegisterQuery = {
  q?: string;
  period: (typeof REGISTER_PERIODS)[number];
  type: (typeof REGISTER_TYPES)[number];
  mode: (typeof REGISTER_MODES)[number];
  status: (typeof REGISTER_STATUSES)[number];
  page: number;
  pageSize: number;
};

type Row = {
  id: string;
  txn_no: string;
  receipt_no: string | null;
  posted_at: Date;
  business_date: string;
  type: string;
  mode: string;
  reference: string | null;
  remarks: string | null;
  amount_paise: string;
  direction: 'in' | 'out';
  status: string;
  status_reason: string | null;
  member_no: string | null;
  full_name: string | null;
  account_no: string | null;
  product: string | null;
  loan_no: string | null;
  loan_emi_paise: string | null;
  staff_no: string | null;
  staff_name: string | null;
  role_code: string | null;
  branch_name: string;
  countersigned_at: Date | null;
  cs_staff_no: string | null;
  cs_staff_name: string | null;
  reversal_of_txn_id: string | null;
};

const n = (v: unknown) => Number(v); // bigint sums arrive as strings
const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
const ROLE_NAME = Object.fromEntries(ROLES.map((r) => [r.code, r.name]));
const TZ = 'Asia/Kolkata';
/** Numeric order of TXN-200001… even when the numbers grow a digit. */
const TXN_ORDER = sql`length(t.txn_no), t.txn_no`;

const SELECT = sql`
  select t.id, t.txn_no, t.receipt_no, t.posted_at, t.business_date::text as business_date, t.type, t.mode, t.reference, t.remarks,
         t.amount_paise, t.direction, t.status, t.status_reason, t.countersigned_at, t.reversal_of_txn_id,
         m.member_no, m.full_name, a.account_no, a.product, l.loan_no, l.emi_paise as loan_emi_paise,
         s.staff_no, s.full_name as staff_name, s.role_code, b.name as branch_name,
         cs.staff_no as cs_staff_no, cs.full_name as cs_staff_name`;
const FROM = sql`
  from transactions t
  left join members m on m.id = t.member_id
  left join accounts a on a.id = t.account_id
  left join loans l on l.id = t.loan_id
  left join staff s on s.id = t.posted_by_staff_id
  left join staff cs on cs.id = t.countersigned_by_staff_id
  join branches b on b.id = t.branch_id`;

/**
 * Read side of money (PRD §5.24 Transactions; receipt reprint). Every entry, pending and reversed
 * ones included, with who posted it; the totals count completed entries only.
 */
@Injectable()
export class TransactionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private async rows<T>(q: SQL): Promise<T[]> {
    return (await this.db.execute(q)).rows as T[];
  }

  private periodFrom(period: RegisterQuery['period']): string | null {
    const today = this.clock.today();
    return period === 'today' ? today : period === '7d' ? addDays(today, -6) : period === '30d' ? addDays(today, -29) : null;
  }

  private where(q: Omit<RegisterQuery, 'page' | 'pageSize'>): SQL {
    const conds: SQL[] = [sql`true`];
    const from = this.periodFrom(q.period);
    if (from) conds.push(sql`t.business_date >= ${from}`);
    if (q.type !== 'all') conds.push(sql`t.type = ${q.type}`);
    if (q.mode !== 'all') conds.push(sql`t.mode = ${q.mode}`);
    if (q.status === 'pending') conds.push(sql`t.status in ('pending_countersign', 'pending_clearance')`);
    else if (q.status !== 'all') conds.push(sql`t.status = ${q.status}`);
    if (q.q) {
      const p = like(q.q);
      conds.push(sql`(t.txn_no ilike ${p} or t.receipt_no ilike ${p} or t.reference ilike ${p} or a.account_no ilike ${p} or l.loan_no ilike ${p} or m.member_no ilike ${p} or m.full_name ilike ${p})`);
    }
    return sql.join(conds, sql` and `);
  }

  private item(r: Row) {
    return {
      txnNo: r.txn_no,
      receiptNo: r.receipt_no,
      postedAt: new Date(r.posted_at).toISOString(),
      businessDate: r.business_date,
      type: r.type,
      typeLabel: txnLabel({ type: r.type, product: r.product }),
      mode: r.mode,
      reference: r.reference,
      remarks: r.remarks,
      amountPaise: n(r.amount_paise),
      direction: r.direction,
      status: r.status,
      statusLabel: statusLabel(r),
      member: r.member_no ? { memberNo: r.member_no, fullName: r.full_name! } : null,
      account: r.account_no ? { accountNo: r.account_no, product: r.product! } : null,
      loanNo: r.loan_no,
      postedBy: r.staff_no ? { staffNo: r.staff_no, fullName: r.staff_name!, role: ROLE_NAME[r.role_code!] } : null,
      branch: { name: r.branch_name },
    };
  }

  async list(q: RegisterQuery) {
    const where = this.where(q);
    const [rows, [agg]] = await Promise.all([
      this.rows<Row>(sql`${SELECT} ${FROM} where ${where} order by t.posted_at desc, length(t.txn_no) desc, t.txn_no desc limit ${q.pageSize} offset ${(q.page - 1) * q.pageSize}`),
      this.rows<{ total: number; net: string }>(sql`
        select count(*)::int as total,
               coalesce(sum(case when t.status = 'completed' then (case when t.direction = 'in' then t.amount_paise else -t.amount_paise end) else 0 end), 0) as net
        ${FROM} where ${where}`),
    ]);
    return { items: rows.map((r) => this.item(r)), page: q.page, pageSize: q.pageSize, total: agg.total, netPaise: n(agg.net) };
  }

  /** KPI cards: the last 30 days (today included). Pending entries count whenever they were made. */
  async stats() {
    const to = this.clock.today();
    const from = addDays(to, -29);
    const inWindow = sql`business_date between ${from} and ${to}`;
    const [s] = await this.rows<{ c_paise: string; c_count: number; p_paise: string; p_count: number; completed: number; pending: number; failed: number }>(sql`
      select coalesce(sum(amount_paise) filter (where ${inWindow} and status = 'completed' and direction = 'in' and type in ('deposit', 'emi', 'share', 'fee')), 0) as c_paise,
             count(*) filter (where ${inWindow} and status = 'completed' and direction = 'in' and type in ('deposit', 'emi', 'share', 'fee'))::int as c_count,
             coalesce(sum(amount_paise) filter (where ${inWindow} and status = 'completed' and type in ('withdrawal', 'disbursal', 'closure_payout')), 0) as p_paise,
             count(*) filter (where ${inWindow} and status = 'completed' and type in ('withdrawal', 'disbursal', 'closure_payout'))::int as p_count,
             count(*) filter (where ${inWindow} and status = 'completed')::int as completed,
             count(*) filter (where status in ('pending_countersign', 'pending_clearance'))::int as pending,
             count(*) filter (where ${inWindow} and status = 'failed')::int as failed
      from transactions`);
    return {
      from,
      to,
      collections: { paise: n(s.c_paise), count: s.c_count },
      payouts: { paise: n(s.p_paise), count: s.p_count },
      net: { paise: n(s.c_paise) - n(s.p_paise), completed: s.completed },
      needsAttention: { pending: s.pending, failed: s.failed },
    };
  }

  async exportCsv(q: Omit<RegisterQuery, 'page' | 'pageSize'>) {
    const rows = await this.rows<Row>(sql`${SELECT} ${FROM} where ${this.where(q)} order by t.posted_at desc, length(t.txn_no) desc, t.txn_no desc`);
    return {
      filename: `transactions-${this.clock.today()}.csv`,
      csv: toCsv([
        ['Date', 'Time', 'Txn ID', 'Receipt', 'Type', 'Member A/c', 'Member', 'Account / loan', 'Mode', 'Reference', 'Amount (₹)', 'Status', 'Posted by'],
        ...rows.map((r) => {
          const i = this.item(r);
          return [
            i.businessDate,
            formatDateTime(new Date(r.posted_at), TZ).split(', ')[1],
            i.txnNo,
            i.receiptNo,
            i.typeLabel,
            i.member?.memberNo,
            i.member?.fullName,
            i.account?.accountNo ?? i.loanNo,
            i.mode,
            i.reference,
            (i.direction === 'in' ? i.amountPaise : -i.amountPaise) / 100,
            i.statusLabel,
            i.postedBy?.fullName,
          ];
        }),
      ]),
    };
  }

  /** One entry with its ledger lines, the other lines on its receipt and countersign / reversal links. */
  async detail(txnNo: string) {
    const [r] = await this.rows<Row>(sql`${SELECT} ${FROM} where t.txn_no = ${txnNo.toUpperCase()}`);
    if (!r) throw Errors.notFound('Transaction');
    const [journal, receiptLines, [reversedBy], [reversalOf]] = await Promise.all([
      this.rows<{ gl_code: string; gl_name: string; account_no: string | null; debit: string; credit: string }>(sql`
        select l.gl_code, g.name as gl_name, a.account_no, l.debit_paise as debit, l.credit_paise as credit
        from journal_entries e join journal_lines l on l.entry_id = e.id join gl_heads g on g.code = l.gl_code left join accounts a on a.id = l.account_id
        where e.txn_id = ${r.id} order by (l.debit_paise > 0) desc, l.gl_code`),
      r.receipt_no ? this.receiptLines(r.receipt_no) : Promise.resolve([]),
      this.rows<{ txn_no: string; receipt_no: string | null; posted_at: Date; remarks: string | null; staff_name: string | null }>(sql`
        select t.txn_no, t.receipt_no, t.posted_at, t.remarks, s.full_name as staff_name from transactions t left join staff s on s.id = t.posted_by_staff_id
        where t.reversal_of_txn_id = ${r.id}`),
      r.reversal_of_txn_id ? this.rows<{ txn_no: string }>(sql`select txn_no from transactions where id = ${r.reversal_of_txn_id}`) : Promise.resolve([]),
    ]);
    return {
      ...this.item(r),
      statusReason: r.status_reason,
      journal: journal.map((l) => ({ glCode: l.gl_code, glName: l.gl_name, accountNo: l.account_no, debitPaise: n(l.debit), creditPaise: n(l.credit) })),
      receiptLines,
      countersign: r.countersigned_at ? { at: new Date(r.countersigned_at).toISOString(), by: { staffNo: r.cs_staff_no!, fullName: r.cs_staff_name! } } : null,
      reversal: reversalOf ? { ofTxnNo: reversalOf.txn_no } : null,
      reversedBy: reversedBy
        ? { txnNo: reversedBy.txn_no, receiptNo: reversedBy.receipt_no, at: new Date(reversedBy.posted_at).toISOString(), by: reversedBy.staff_name, reason: reversedBy.remarks }
        : null,
    };
  }

  private async receiptLines(receiptNo: string) {
    const rows = await this.rows<{ txn_no: string; narration: string | null; account_no: string | null; amount: string; status: string }>(sql`
      select t.txn_no, e.narration, a.account_no, t.amount_paise as amount, t.status
      from transactions t left join journal_entries e on e.txn_id = t.id left join accounts a on a.id = t.account_id
      where t.receipt_no = ${receiptNo} order by ${TXN_ORDER}`);
    // Every entry on a receipt is a completed (or since reversed) posting, so it has its journal entry.
    return rows.map((x) => ({ txnNo: x.txn_no, label: x.narration!, accountNo: x.account_no, amountPaise: n(x.amount), status: x.status }));
  }

  /** Reprint (PRD §4.4 print actions): every line on the receipt, marked as a duplicate copy. Logged. */
  async receipt(receiptNo: string, auth: AuthContext, meta: PostingMeta) {
    const no = receiptNo.toUpperCase();
    const rows = await this.rows<Row>(sql`${SELECT} ${FROM} where t.receipt_no = ${no} order by ${TXN_ORDER}`);
    if (!rows.length) throw Errors.notFound('Receipt');
    const lines = await this.receiptLines(no);
    const first = rows[0];
    await this.audit.record({
      action: 'receipt.reprinted',
      module: 'cash',
      actor: { type: 'staff', id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleName },
      record: { type: 'receipt', id: no },
      request: meta,
    });
    return {
      receiptNo: no,
      kind: no.startsWith('PAY-') ? 'voucher' : no.startsWith('REV-') ? 'reversal' : 'receipt',
      duplicate: true,
      status: first.status,
      postedAt: new Date(first.posted_at).toISOString(),
      businessDate: first.business_date,
      mode: first.mode,
      reference: first.reference,
      remarks: rows.find((r) => r.remarks)?.remarks ?? null,
      member: { memberNo: first.member_no!, fullName: first.full_name! },
      lines: lines.map(({ status: _s, ...l }) => l),
      totalPaise: lines.reduce((s, l) => s + l.amountPaise, 0),
      postedBy: { staffNo: first.staff_no!, fullName: first.staff_name! },
      countersignedBy: first.cs_staff_no ? { staffNo: first.cs_staff_no, fullName: first.cs_staff_name! } : null,
      branch: { name: first.branch_name },
    };
  }
}
