import { Controller, Get, Inject, Injectable, Module, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { sql, type SQL } from 'drizzle-orm';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth } from '../../common/auth/decorators';
import { Clock } from '../../common/clock';
import { formatDate, formatDateTime } from '../../common/dates';
import { rupees } from '../../common/money';
import { DB, type Db } from '../../db/db.module';

/**
 * Global search (PRD §4.1 top bar, §5.35 results; backend plan M17): members, loans, transactions
 * and deposit accounts by name, member ID, mobile, loan no., receipt no., reference or account no.
 * Each group only for people allowed to see it. Read-only SQL across tables (like reports).
 */
export const SEARCH_GROUPS = ['Members', 'Loans', 'Transactions', 'Accounts'] as const;
type Group = (typeof SEARCH_GROUPS)[number];
const TYPE_OF: Record<string, Group> = { members: 'Members', loans: 'Loans', transactions: 'Transactions', accounts: 'Accounts' };
const CAN: Record<Group, string[]> = {
  Members: ['members.view'],
  Loans: ['loans.view'],
  Transactions: ['deposits.view', 'withdrawals.view', 'repayments.view'],
  Accounts: ['deposits.view', 'members.view'],
};

const q = z.string({ error: 'Type at least 2 characters to search' }).trim().min(2, 'Type at least 2 characters to search').max(60);
export class SuggestQueryDto extends createZodDto(z.object({ q })) {}
export class SearchQueryDto extends createZodDto(
  z.object({
    q,
    type: z.enum(['all', 'members', 'loans', 'transactions', 'accounts']).default('all'),
    branch: z.string().trim().toUpperCase().optional().describe('Branch code'),
    date: z.enum(['any', 'today', '7d', '30d', 'year']).default('any').describe('Transactions only'),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  }),
) {}

const tone = z.enum(['success', 'warning', 'danger', 'info', 'neutral', 'brand']);
const hit = z.object({
  group: z.enum(SEARCH_GROUPS),
  id: z.string(),
  title: z.string(),
  name: z.string().optional(),
  sub: z.string(),
  href: z.string(),
  badge: z.object({ label: z.string(), tone }).optional(),
  amount: z.object({ value: z.string(), tone: z.enum(['success', 'danger', 'default']) }).optional(),
  cols: z.array(z.string()),
  date: z.string().optional(),
});
export type Hit = z.infer<typeof hit>;
const groups = z.object({ Members: z.array(hit), Loans: z.array(hit), Transactions: z.array(hit), Accounts: z.array(hit) });
export class SearchResultDto extends createZodDto(
  z.object({
    q: z.string(),
    groups,
    counts: z.object({ Members: z.number().int().nullable(), Loans: z.number().int().nullable(), Transactions: z.number().int().nullable(), Accounts: z.number().int().nullable() }).describe('null = you can’t see that group'),
    total: z.number().int(),
  }),
) {}

const like = (s: string) => `%${s.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
const digits = (s: string) => s.replace(/\D/g, '');
const mobile = (m: string) => (m.length === 10 ? `+91 ${m.slice(0, 5)} ${m.slice(5)}` : m);
const MEMBER_TONE: Record<string, z.infer<typeof tone>> = { active: 'success', dormant: 'warning', pending_approval: 'info', deactivated: 'neutral', rejected: 'danger' };
const MEMBER_LABEL: Record<string, string> = { active: 'Active', dormant: 'Dormant', pending_approval: 'Pending approval', deactivated: 'Deactivated', rejected: 'Rejected' };
const LOAN_LABEL: Record<string, [string, z.infer<typeof tone>]> = {
  draft: ['Draft', 'neutral'],
  block_pending: ['Funds to block', 'warning'],
  pending_approval: ['Pending approval', 'warning'],
  ready_to_issue: ['Ready to issue', 'info'],
  active: ['Active', 'success'],
  closed: ['Closed', 'neutral'],
  foreclosed: ['Closed', 'neutral'],
  rejected: ['Rejected', 'danger'],
};
const PRODUCT: Record<string, string> = { SB: 'Savings', CD: 'Compulsory deposit', RD: 'Recurring deposit', FD: 'Fixed deposit', SHARE: 'Share capital' };

@Injectable()
export class SearchService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
  ) {}

  private can(auth: AuthContext, g: Group) {
    return CAN[g].some((p) => auth.permissions.has(p));
  }

  private branch(alias: string, code?: string): SQL {
    return code ? sql`${sql.raw(alias)}.branch_id = (select id from branches where code = ${code})` : sql`true`;
  }

  private async members(text: string, limit: number, branch?: string) {
    const p = like(text);
    const d = digits(text);
    const where = sql`(m.full_name ilike ${p} or m.member_no ilike ${p} ${d.length >= 4 ? sql`or m.mobile like ${like(d)}` : sql``}) and ${this.branch('m', branch)}`;
    const [{ rows }, c] = await Promise.all([
      this.db.execute<{ member_no: string; full_name: string; mobile: string; status: string; deposits: string; active: string; loan_no: string | null; closed: string }>(sql`
        select m.member_no, m.full_name, m.mobile, m.status,
               (select coalesce(sum(balance_paise), 0) from accounts a where a.member_id = m.id and a.status = 'active' and a.product <> 'SHARE') as deposits,
               (select count(*) from loans l where l.member_id = m.id and l.status = 'active') as active,
               (select loan_no from loans l where l.member_id = m.id and l.status = 'active' limit 1) as loan_no,
               (select count(*) from loans l where l.member_id = m.id and l.status in ('closed', 'foreclosed')) as closed
        from members m where ${where} order by (m.member_no ilike ${p}) desc, m.full_name limit ${limit}`),
      this.db.execute<{ n: string }>(sql`select count(*) as n from members m where ${where}`),
    ]);
    const hits: Hit[] = rows.map((m) => {
      const active = Number(m.active);
      return {
        group: 'Members',
        id: m.member_no,
        title: m.full_name,
        sub: `${m.member_no} · ${mobile(m.mobile)}${active ? ` · ${active} active loan${active > 1 ? 's' : ''}` : ''}`,
        href: `/members/${m.member_no}`,
        badge: { label: MEMBER_LABEL[m.status] ?? m.status, tone: MEMBER_TONE[m.status] ?? 'neutral' },
        cols: [mobile(m.mobile), rupees(Number(m.deposits)), active ? `${active} active${m.loan_no ? ` · ${m.loan_no}` : ''}` : Number(m.closed) ? `${m.closed} closed` : '—'],
      };
    });
    return { hits, count: Number(c.rows[0].n) };
  }

  private async loans(text: string, limit: number, branch?: string) {
    const p = like(text);
    const where = sql`(l.loan_no ilike ${p} or m.full_name ilike ${p} or m.member_no ilike ${p}) and l.status <> 'draft' and ${this.branch('l', branch)}`;
    const [{ rows }, c] = await Promise.all([
      this.db.execute<{ loan_no: string; full_name: string; status: string; scheme: string; principal: string; outstanding: string; closed_on: string | null }>(sql`
        select l.loan_no, m.full_name, l.status, s.name as scheme, l.principal_paise as principal, l.principal_outstanding_paise as outstanding, l.closed_on::text as closed_on
        from loans l join members m on m.id = l.member_id join loan_schemes s on s.id = l.scheme_id
        where ${where} order by l.loan_no desc limit ${limit}`),
      this.db.execute<{ n: string }>(sql`select count(*) as n from loans l join members m on m.id = l.member_id where ${where}`),
    ]);
    const hits: Hit[] = rows.map((l) => {
      const [label, t] = LOAN_LABEL[l.status] ?? [l.status, 'neutral'];
      const running = l.status === 'active';
      const done = l.status === 'closed' || l.status === 'foreclosed';
      return {
        group: 'Loans',
        id: l.loan_no,
        title: l.loan_no,
        name: l.full_name,
        sub: `${l.scheme} · ${running ? `${rupees(Number(l.outstanding))} outstanding` : done ? `closed${l.closed_on ? ` ${formatDate(l.closed_on)}` : ''}` : `${rupees(Number(l.principal))} · ${label.toLowerCase()}`}`,
        href: `/loans/${l.loan_no}`,
        badge: { label, tone: t },
        cols: [l.scheme, rupees(Number(l.principal)), running || done ? rupees(Number(l.outstanding)) : '—'],
      };
    });
    return { hits, count: Number(c.rows[0].n) };
  }

  private dateFrom(range: string): string | null {
    const today = this.clock.today();
    const back = { today: 0, '7d': 6, '30d': 29, year: 364 }[range];
    if (back === undefined) return null;
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - back);
    return d.toISOString().slice(0, 10);
  }

  private async transactions(text: string, limit: number, branch?: string, range = 'any') {
    const p = like(text);
    const from = this.dateFrom(range);
    const where = sql`(t.txn_no ilike ${p} or t.receipt_no ilike ${p} or t.reference ilike ${p} or m.full_name ilike ${p} or m.member_no ilike ${p} or a.account_no ilike ${p})
                      and ${this.branch('t', branch)} ${from ? sql`and t.business_date >= ${from}` : sql``}`;
    const [{ rows }, c] = await Promise.all([
      this.db.execute<{ txn_no: string; receipt_no: string | null; type: string; direction: string; status: string; amount: string; posted_at: Date; business_date: string; full_name: string | null; account_no: string | null; loan_no: string | null }>(sql`
        select t.txn_no, t.receipt_no, t.type, t.direction, t.status, t.amount_paise as amount, t.posted_at, t.business_date::text as business_date, m.full_name, a.account_no, l.loan_no
        from transactions t left join members m on m.id = t.member_id left join accounts a on a.id = t.account_id left join loans l on l.id = t.loan_id
        where ${where} order by t.posted_at desc limit ${limit}`),
      this.db.execute<{ n: string }>(sql`select count(*) as n from transactions t left join members m on m.id = t.member_id left join accounts a on a.id = t.account_id where ${where}`),
    ]);
    const TYPE: Record<string, string> = { deposit: 'Deposit', withdrawal: 'Withdrawal', emi: 'EMI', disbursal: 'Loan payout', share: 'Shares', fee: 'Fee', interest: 'Interest', closure_payout: 'Closure payout', reversal: 'Reversal', transfer: 'Transfer' };
    const tz = this.clock.timeZone;
    const hits: Hit[] = rows.map((t) => {
      const out = t.direction === 'out';
      const done = t.status === 'completed';
      const voucher = t.receipt_no ?? t.txn_no;
      return {
        group: 'Transactions',
        id: t.txn_no,
        title: `${voucher} · ${TYPE[t.type] ?? t.type}`,
        name: t.full_name ?? undefined,
        sub: `${formatDate(t.business_date)}${t.account_no ? ` · ${t.account_no}` : t.loan_no ? ` · ${t.loan_no}` : ''}`,
        href: t.loan_no ? `/loans/${t.loan_no}/transactions?receipt=${encodeURIComponent(voucher)}` : `/transactions?q=${encodeURIComponent(t.txn_no)}`,
        amount: { value: rupees(Number(t.amount)), tone: out ? 'danger' : 'success' },
        badge: done
          ? { label: out ? 'Paid out' : 'Received', tone: 'success' }
          : t.status === 'reversed'
            ? { label: 'Reversed', tone: 'danger' }
            : t.status === 'pending_countersign'
              ? { label: 'Awaiting countersign', tone: 'warning' }
              : { label: t.status === 'failed' ? 'Declined' : t.status, tone: 'neutral' },
        cols: [formatDateTime(new Date(t.posted_at), tz), rupees(Number(t.amount))],
        date: t.business_date,
      };
    });
    return { hits, count: Number(c.rows[0].n) };
  }

  private async accounts(text: string, limit: number, branch?: string) {
    const p = like(text);
    const where = sql`(a.account_no ilike ${p} or m.full_name ilike ${p} or m.member_no ilike ${p}) and a.product <> 'SHARE' and ${this.branch('a', branch)}`;
    const [{ rows }, c] = await Promise.all([
      this.db.execute<{ account_no: string; product: string; status: string; balance: string; blocked: string; member_no: string; full_name: string }>(sql`
        select a.account_no, a.product, a.status, a.balance_paise as balance, a.blocked_paise as blocked, m.member_no, m.full_name
        from accounts a join members m on m.id = a.member_id where ${where} order by a.account_no limit ${limit}`),
      this.db.execute<{ n: string }>(sql`select count(*) as n from accounts a join members m on m.id = a.member_id where ${where}`),
    ]);
    const hits: Hit[] = rows.map((a) => ({
      group: 'Accounts',
      id: a.account_no,
      title: `${a.account_no} · ${PRODUCT[a.product] ?? a.product}`,
      name: a.full_name,
      sub: `${rupees(Number(a.balance))} balance · ${rupees(Math.max(0, Number(a.balance) - Number(a.blocked)))} available`,
      href: `/members/${a.member_no}/passbook`,
      badge: a.status === 'active' ? (Number(a.blocked) > 0 ? { label: 'Part blocked', tone: 'warning' } : { label: 'Active', tone: 'success' }) : { label: a.status === 'closed' ? 'Closed' : a.status, tone: 'neutral' },
      cols: [PRODUCT[a.product] ?? a.product, rupees(Number(a.balance))],
    }));
    return { hits, count: Number(c.rows[0].n) };
  }

  async search(input: { q: string; type: string; branch?: string; date: string; limit: number }, auth: AuthContext) {
    const wanted = input.type === 'all' ? [...SEARCH_GROUPS] : [TYPE_OF[input.type]];
    const run: Record<Group, () => Promise<{ hits: Hit[]; count: number }>> = {
      Members: () => this.members(input.q, input.limit, input.branch),
      Loans: () => this.loans(input.q, input.limit, input.branch),
      Transactions: () => this.transactions(input.q, input.limit, input.branch, input.date),
      Accounts: () => this.accounts(input.q, input.limit, input.branch),
    };
    const out = { q: input.q, groups: { Members: [], Loans: [], Transactions: [], Accounts: [] } as Record<Group, Hit[]>, counts: { Members: null, Loans: null, Transactions: null, Accounts: null } as Record<Group, number | null>, total: 0 };
    await Promise.all(
      SEARCH_GROUPS.filter((g) => this.can(auth, g)).map(async (g) => {
        const r = wanted.includes(g) ? await run[g]() : { hits: [], count: (await run[g]()).count };
        out.groups[g] = r.hits;
        out.counts[g] = r.count;
      }),
    );
    out.total = Object.values(out.counts).reduce<number>((s, c) => s + (c ?? 0), 0);
    return out;
  }
}

@ApiTags('Search')
@ApiCookieAuth()
@Controller('search')
export class SearchController {
  constructor(@Inject(SearchService) private readonly search: SearchService) {}

  @Get('suggest')
  @ApiOperation({ summary: 'Top-bar quick results: up to 5 per group' })
  @ApiOkResponse({ type: SearchResultDto })
  suggest(@Query() q: SuggestQueryDto, @CurrentAuth() auth: AuthContext) {
    return this.search.search({ q: q.q, type: 'all', date: 'any', limit: 5 }, auth);
  }

  @Get()
  @ApiOperation({ summary: 'All results: tabs All / Members / Loans / Transactions / Accounts with counts; branch and date filters' })
  @ApiOkResponse({ type: SearchResultDto })
  results(@Query() q: SearchQueryDto, @CurrentAuth() auth: AuthContext) {
    return this.search.search(q, auth);
  }
}

@Module({ controllers: [SearchController], providers: [SearchService] })
export class SearchModule {}
