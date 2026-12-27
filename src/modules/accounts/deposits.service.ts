import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { Clock } from '../../common/clock';
import { toCsv } from '../../common/csv';
import { addDays, addMonths, formatDate, monthStart } from '../../common/dates';
import { Errors } from '../../common/errors';
import { rupees } from '../../common/money';
import { DB, type Db } from '../../db/db.module';
import { fiscalYear } from '../cash/ledger-rules';
import { PRODUCT_NAME } from './accounts.service';
import type { AccountProduct } from './accounts.schema';

type Period = 'fy' | '3m' | '30d' | 'all';
type ListQuery = { tab: 'all' | 'SB' | 'RD' | 'FD' | 'blocked'; status: 'active' | 'closure_requested' | 'all'; branchId?: string; q?: string; page: number; pageSize: number };

const n = (v: unknown) => Number(v ?? 0);
const round1 = (v: number) => Math.round(v * 10) / 10;
const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
const INSTRUCTION_TEXT = { renew: 'renews', payout_sb: 'pays out to savings', payout_bank: 'pays out to the bank account' } as const;
const DEPOSIT_PRODUCTS = sql.raw(`('SB', 'RD', 'FD')`);
const STATUS_TEXT = { active: 'Active', closure_requested: 'Closure requested', matured: 'Matured', closed: 'Closed' } as const;

/**
 * Read side of deposits (PRD §5.23 Deposits screen, §5.8 passbook). Everything money-related is read
 * from the ledger (journal lines against each account), so it always matches the postings.
 */
@Injectable()
export class DepositsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
  ) {}

  private async rows<T>(q: SQL): Promise<T[]> {
    return (await this.db.execute(q)).rows as T[];
  }

  // ── Deposits screen ────────────────────────────────────────────────────────────────────────
  async overview() {
    const today = this.clock.today();
    const fyStart = `${fiscalYear(today).slice(0, 4)}-04-01`;
    const [[tot], [month], [maturing], [interest], schemes, capital, branchList] = await Promise.all([
      this.rows<{ accounts: number; balance: string; blocked: string; blocked_accounts: number }>(sql`
        select count(*)::int as accounts, coalesce(sum(balance_paise), 0) as balance, coalesce(sum(blocked_paise), 0) as blocked,
               count(*) filter (where blocked_paise > 0)::int as blocked_accounts
        from accounts where status = 'active' and product in ${DEPOSIT_PRODUCTS}`),
      this.rows<{ net: string }>(sql`
        select coalesce(sum(l.credit_paise - l.debit_paise), 0) as net
        from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
        where a.product in ${DEPOSIT_PRODUCTS} and e.business_date >= ${monthStart(today)}`),
      this.rows<{ paise: string; count: number }>(sql`
        select coalesce(sum(a.balance_paise), 0) as paise, count(*)::int as count
        from accounts a join account_fd_terms f on f.account_id = a.id
        where a.status = 'active' and f.maturity_date between ${today} and ${addDays(today, 30)}`),
      this.rows<{ paise: string }>(sql`select coalesce(sum(amount_paise), 0) as paise from transactions where type = 'interest' and status = 'completed' and business_date >= ${fyStart}`),
      this.rows<{ product: AccountProduct; accounts: number; balance: string; blocked: string; rate_bp: number; name: string }>(sql`
        with s as (
          select id, product, name, rate_bp, sort_order, row_number() over (partition by product order by sort_order) as main
          from deposit_schemes where active and product in ${DEPOSIT_PRODUCTS}
        )
        select s.product, s.name, s.rate_bp, count(a.id)::int as accounts, coalesce(sum(a.balance_paise), 0) as balance, coalesce(sum(a.blocked_paise), 0) as blocked
        from s
        -- Accounts recorded before schemes existed have none: they count under their product's main scheme.
        left join accounts a on a.status = 'active' and (a.scheme_id = s.id or (a.scheme_id is null and s.main = 1 and a.product = s.product))
        group by s.id, s.product, s.name, s.rate_bp, s.sort_order order by s.sort_order`),
      this.rows<{ product: string; paise: string; members: number }>(sql`
        select product, coalesce(sum(balance_paise), 0) as paise, count(distinct member_id)::int as members
        from accounts where status = 'active' and product = 'CD' group by product
        union all
        select 'ALL', 0, count(distinct member_id)::int from accounts where status = 'active' and product in ('SB', 'CD', 'RD', 'FD')`),
      this.branchOptions(),
    ]);
    const total = n(tot.balance);
    const before = total - n(month.net);
    const cap = (p: string) => {
      const r = capital.find((c) => c.product === p);
      return { paise: n(r?.paise), members: r?.members ?? 0 };
    };
    return {
      totals: {
        depositsPaise: total,
        accounts: tot.accounts,
        changePct: before > 0 ? round1((n(month.net) / before) * 100) : null,
        blockedPaise: n(tot.blocked),
        blockedAccounts: tot.blocked_accounts,
        maturing: { paise: n(maturing.paise), count: maturing.count },
        interestPaidFyPaise: n(interest.paise),
      },
      schemes: schemes.map((s) => ({ product: s.product, name: s.name, rateBp: s.rate_bp, accounts: s.accounts, balancePaise: n(s.balance), blockedPaise: n(s.blocked), sharePct: total ? round1((n(s.balance) / total) * 100) : 0 })),
      memberCapital: { compulsory: cap('CD') }, // no share capital (Dec 2026)
      members: cap('ALL').members,
      branches: branchList,
    };
  }

  /** Branch filter options: open offices, plus any branch that still holds deposit accounts. */
  private branchOptions() {
    return this.rows<{ id: string; name: string }>(sql`
      select b.id, b.name from branches b
      where (b.active and b.kind = 'office') or exists (select 1 from accounts a where a.branch_id = b.id and a.product in ${DEPOSIT_PRODUCTS})
      order by b.sort_order, b.name`);
  }

  async list(q: ListQuery) {
    return this.query(q, { limit: q.pageSize, offset: (q.page - 1) * q.pageSize });
  }

  /** The filtered list as CSV: every matching account, not one page. */
  async listCsv(q: Omit<ListQuery, 'page' | 'pageSize'>) {
    const { items } = await this.query({ ...q, page: 1, pageSize: 0 }, null);
    const r = (paise: number) => paise / 100;
    return {
      filename: `deposit-accounts-${this.clock.today()}.csv`,
      csv: toCsv([
        ['Account', 'Member A/c', 'Member', 'Mobile', 'Scheme', 'Rate (% p.a.)', 'Balance (₹)', 'Blocked (₹)', 'Available (₹)', 'Details', 'Status', 'Branch', 'Opened on'],
        ...items.map((a) => [
          a.accountNo,
          a.member.memberNo,
          a.member.fullName,
          a.member.mobile,
          a.productName,
          a.rateBp / 100,
          r(a.balancePaise),
          r(a.blockedPaise),
          r(a.availablePaise),
          a.detail,
          STATUS_TEXT[a.status as keyof typeof STATUS_TEXT],
          a.branch.name,
          a.openedOn,
        ]),
      ]),
    };
  }

  private async query(q: ListQuery, paging: { limit: number; offset: number } | null) {
    const conds: SQL[] = [q.tab === 'all' || q.tab === 'blocked' ? sql`a.product in ${DEPOSIT_PRODUCTS}` : sql`a.product = ${q.tab}`];
    if (q.tab === 'blocked') conds.push(sql`a.blocked_paise > 0`);
    if (q.status !== 'all') conds.push(sql`a.status = ${q.status}`);
    if (q.branchId) conds.push(sql`a.branch_id = ${q.branchId}`);
    if (q.q) {
      const p = like(q.q);
      conds.push(sql`(a.account_no ilike ${p} or m.full_name ilike ${p} or m.member_no ilike ${p} or m.mobile like ${p})`);
    }
    const where = sql.join(conds, sql` and `);
    const from = sql`
      from accounts a
      join members m on m.id = a.member_id
      join branches b on b.id = a.branch_id
      left join account_rd_terms rd on rd.account_id = a.id
      left join account_fd_terms fd on fd.account_id = a.id`;
    type Row = {
      account_no: string; product: AccountProduct; status: string; rate_bp: number; balance: string; blocked: string; opened_on: string;
      member_no: string; full_name: string; mobile: string; branch_id: string; branch_name: string;
      held: string; instalment: string | null; tenure: number | null; maturity_rd: string | null; maturity_fd: string | null; instruction: keyof typeof INSTRUCTION_TEXT | null; paid: number;
    };
    const [rows, [{ total }]] = await Promise.all([
      this.rows<Row>(sql`
        select a.account_no, a.product, a.status, a.rate_bp, a.balance_paise as balance, a.blocked_paise as blocked, a.opened_on::text as opened_on,
               m.member_no, m.full_name, m.mobile, b.id as branch_id, b.name as branch_name,
               rd.instalment_paise as instalment, rd.tenure_months as tenure, rd.maturity_date::text as maturity_rd,
               fd.maturity_date::text as maturity_fd, fd.maturity_instruction as instruction,
               (select count(*) from journal_lines l where l.account_id = a.id and l.credit_paise > 0)::int as paid,
               (select coalesce(sum(h.amount_paise), 0) from transactions h where h.account_id = a.id and h.status = 'pending_countersign') as held
        ${from} where ${where} order by a.account_no ${paging ? sql`limit ${paging.limit} offset ${paging.offset}` : sql``}`),
      this.rows<{ total: number }>(sql`select count(*)::int as total ${from} where ${where}`),
    ]);
    return {
      items: rows.map((r) => {
        const balance = n(r.balance);
        const blocked = n(r.blocked);
        const detail =
          r.product === 'RD'
            ? r.tenure // accounts opened before RD terms were recorded have none
              ? `${rupees(n(r.instalment))} a month · ${r.paid} of ${r.tenure} paid`
              : 'Recurring deposit'
            : r.product === 'FD'
              ? r.maturity_fd
                ? `Matures ${formatDate(r.maturity_fd)} · ${INSTRUCTION_TEXT[r.instruction!]}`
                : 'Fixed deposit'
              : blocked > 0
                ? `${rupees(blocked)} blocked as security`
                : 'Withdrawable';
        return {
          accountNo: r.account_no,
          product: r.product,
          productName: PRODUCT_NAME[r.product],
          status: r.status,
          openedOn: r.opened_on,
          rateBp: r.rate_bp,
          balancePaise: balance,
          blockedPaise: blocked,
          heldPaise: n(r.held),
          availablePaise: balance - blocked - n(r.held),
          detail,
          member: { memberNo: r.member_no, fullName: r.full_name, mobile: r.mobile },
          branch: { id: r.branch_id, name: r.branch_name },
        };
      }),
      page: q.page,
      pageSize: q.pageSize,
      total,
    };
  }

  // ── Passbook ───────────────────────────────────────────────────────────────────────────────
  private periodStart(period: Period): string | null {
    const today = this.clock.today();
    if (period === 'fy') return `${fiscalYear(today).slice(0, 4)}-04-01`;
    if (period === '3m') return addMonths(today, -3);
    if (period === '30d') return addDays(today, -30);
    return null;
  }

  async passbook(accountNo: string, period: Period, type: 'all' | 'credit' | 'debit') {
    const [acct] = await this.rows<{ id: string; account_no: string; product: AccountProduct; member_no: string; full_name: string }>(sql`
      select a.id, a.account_no, a.product, m.member_no, m.full_name from accounts a join members m on m.id = a.member_id where a.account_no = ${accountNo.toUpperCase()}`);
    if (!acct) throw Errors.notFound('Account');
    const from = this.periodStart(period);
    const [[opening], lines] = await Promise.all([
      from
        ? this.rows<{ paise: string }>(sql`
            select coalesce(sum(l.credit_paise - l.debit_paise), 0) as paise from journal_lines l join journal_entries e on e.id = l.entry_id
            where l.account_id = ${acct.id} and e.business_date < ${from}`)
        : Promise.resolve([{ paise: '0' }]),
      this.rows<{ txn_no: string; receipt_no: string | null; posted_at: Date; business_date: string; narration: string; mode: string; reference: string | null; debit: string; credit: string; staff: string | null }>(sql`
        select t.txn_no, t.receipt_no, t.posted_at, e.business_date::text as business_date, e.narration, t.mode, t.reference,
               l.debit_paise as debit, l.credit_paise as credit, s.full_name as staff
        from journal_lines l
        join journal_entries e on e.id = l.entry_id
        join transactions t on t.id = e.txn_id
        left join staff s on s.id = t.posted_by_staff_id
        where l.account_id = ${acct.id} ${from ? sql`and e.business_date >= ${from}` : sql``}
        order by t.posted_at, t.txn_no`),
    ]);
    let running = n(opening.paise);
    const all = lines.map((l) => {
      running += n(l.credit) - n(l.debit);
      return {
        txnNo: l.txn_no,
        receiptNo: l.receipt_no,
        postedAt: new Date(l.posted_at).toISOString(),
        businessDate: l.business_date,
        particulars: l.narration,
        mode: l.mode,
        reference: l.reference,
        debitPaise: n(l.debit),
        creditPaise: n(l.credit),
        balancePaise: running,
        postedBy: l.staff,
      };
    });
    const credits = all.filter((r) => r.creditPaise > 0);
    const debits = all.filter((r) => r.debitPaise > 0);
    return {
      account: { accountNo: acct.account_no, product: acct.product, productName: PRODUCT_NAME[acct.product], member: { memberNo: acct.member_no, fullName: acct.full_name } },
      from,
      to: this.clock.today(),
      openingBalancePaise: n(opening.paise),
      credits: { totalPaise: credits.reduce((s, r) => s + r.creditPaise, 0), count: credits.length },
      debits: { totalPaise: debits.reduce((s, r) => s + r.debitPaise, 0), count: debits.length },
      closingBalancePaise: running,
      rows: type === 'credit' ? credits : type === 'debit' ? debits : all,
    };
  }

  async passbookCsv(accountNo: string, period: Period, type: 'all' | 'credit' | 'debit') {
    const p = await this.passbook(accountNo, period, type);
    const r = (paise: number) => (paise ? paise / 100 : '');
    return {
      filename: `passbook-${p.account.accountNo}-${p.to}.csv`,
      csv: toCsv([
        ['Date', 'Txn ID', 'Receipt', 'Particulars', 'Mode', 'Reference', 'Debit (₹)', 'Credit (₹)', 'Balance (₹)'],
        ...p.rows.map((x) => [x.businessDate, x.txnNo, x.receiptNo, x.particulars, x.mode, x.reference, r(x.debitPaise), r(x.creditPaise), x.balancePaise / 100]),
      ]),
    };
  }
}
