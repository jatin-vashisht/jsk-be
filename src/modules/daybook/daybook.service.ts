import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { eq, sql, type SQL } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { toCsv } from '../../common/csv';
import { addDays, formatDateTime, formatDayLabel, formatTime, type IsoDate } from '../../common/dates';
import { AppError, FieldErrors } from '../../common/errors';
import { uuidv7 } from '../../common/ids';
import { rupees } from '../../common/money';
import type { RequestMeta } from '../../common/request-meta';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { ApprovalsService } from '../approvals/approvals.service';
import { AuditService } from '../audit/audit.service';
import { Notify } from '../notifications/notify';
import { dayClosed } from './day-lock';
import { DAY_HEADS, dayActions, differenceText, headOf, voucherDetail } from './daybook-rules';
import { dayBooks, type DayBookStatus } from './daybook.schema';
import type { DayBook, DayBookQuery } from './daybook.dto';

type Row = typeof dayBooks.$inferSelect;
type Entry = DayBook['entries'][number];
type EntryRow = {
  txn_no: string;
  receipt_no: string | null;
  posted_at: Date;
  type: string;
  mode: string;
  direction: 'in' | 'out';
  amount_paise: string;
  status: string;
  member_no: string | null;
  full_name: string | null;
  account_no: string | null;
  product: string | null;
  loan_no: string | null;
  staff_no: string | null;
  staff_name: string | null;
  branch_code: string;
  branch_name: string;
  orig_type: string | null;
  orig_product: string | null;
  orig_receipt: string | null;
  rev_receipt: string | null;
  rev_date: string | null;
};
type Cash = { openingPaise: number; inPaise: number; outPaise: number; expectedClosingPaise: number };

const n = (v: unknown) => Number(v ?? 0);
/** Money that really moved that day: completed entries, and entries reversed later (the reversal is its own entry). */
const MOVED = sql`('completed', 'reversed')`;
const DAYS_BACK = 30;

const notCounted = () => new AppError(HttpStatus.CONFLICT, 'DAY_NOT_COUNTED', 'Count the cash first: the day book can be approved once the cash count is in.');
const notClosed = (date: IsoDate) => new AppError(HttpStatus.CONFLICT, 'DAY_NOT_CLOSED', `The day book for ${formatDayLabel(date)} isn't approved, so there is nothing to reopen.`);
const pastDay = () => new AppError(HttpStatus.CONFLICT, 'DAY_PAST', "Only today's day book can be reopened: entries can only be posted to today.");
const ahead = () => new AppError(HttpStatus.BAD_REQUEST, 'DAY_AHEAD', "That day hasn't started yet.");
const changed = (expected: number) =>
  new AppError(HttpStatus.CONFLICT, 'DAY_CHANGED', `Entries were posted after the cash was counted (expected cash is now ${rupees(expected)}). Count the cash again.`, { expectedClosingPaise: expected });

/**
 * Day book and day end (PRD §5.27, §6.7; decision D12). A read model over transactions and the
 * cash ledger (reporting modules may read across tables), plus the count → approve → (reopen)
 * workflow on `day_books`. The lock itself is DayLock, used by the PostingService.
 */
@Injectable()
export class DayBookService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
    @Inject(Notify) private readonly notify: Notify,
  ) {
    this.approvals.register('daybook.approve', {
      permission: 'superadmin',
      describe: async (date) => {
        const row = await this.row(this.checkDate(date));
        if (row?.status === 'approved') throw dayClosed(date);
        if (row?.status !== 'counted') throw notCounted();
        return { recordId: date, amountPaise: row.countedCashPaise!, text: `Approve the day book for ${formatDayLabel(date)} · closing cash ${rupees(row.countedCashPaise!)} (${differenceText(row.differencePaise!)})` };
      },
    });
    this.approvals.register('daybook.reopen', {
      permission: 'superadmin',
      describe: async (date) => {
        const row = await this.row(this.checkDate(date));
        if (row?.status !== 'approved') throw notClosed(date);
        if (date !== this.clock.today()) throw pastDay();
        return { recordId: date, amountPaise: row.countedCashPaise!, text: `Reopen the day book for ${formatDayLabel(date)} so more entries can be posted` };
      },
    });
  }

  private async rows<T>(q: SQL, tx: DbOrTx = this.db): Promise<T[]> {
    return (await tx.execute(q)).rows as T[];
  }

  private async row(date: IsoDate, tx: DbOrTx = this.db, lock = false): Promise<Row | undefined> {
    const q = tx.select().from(dayBooks).where(eq(dayBooks.businessDate, date));
    const [r] = lock ? await q.for('update') : await q;
    return r;
  }

  /** A real date, not in the future. */
  private checkDate(date: IsoDate): IsoDate {
    if (date > this.clock.today()) throw ahead();
    return date;
  }

  /** Cash in hand from the cash ledger: before the day, and what came in and went out on it. */
  async cashPosition(date: IsoDate, tx: DbOrTx = this.db): Promise<Cash> {
    const [r] = await this.rows<{ opening: string; cash_in: string; cash_out: string }>(
      sql`
      select coalesce(sum(case when je.business_date < ${date} then jl.debit_paise - jl.credit_paise end), 0) as opening,
             coalesce(sum(case when je.business_date = ${date} then jl.debit_paise end), 0) as cash_in,
             coalesce(sum(case when je.business_date = ${date} then jl.credit_paise end), 0) as cash_out
      from journal_lines jl join journal_entries je on je.id = jl.entry_id
      where jl.gl_code = 'CASH' and je.business_date <= ${date}`,
      tx,
    );
    const openingPaise = n(r.opening);
    const inPaise = n(r.cash_in);
    const outPaise = n(r.cash_out);
    return { openingPaise, inPaise, outPaise, expectedClosingPaise: openingPaise + inPaise - outPaise };
  }

  private async entries(date: IsoDate): Promise<Entry[]> {
    const rows = await this.rows<EntryRow>(sql`
      select t.txn_no, t.receipt_no, t.posted_at, t.type, t.mode, t.direction, t.amount_paise, t.status,
             m.member_no, m.full_name, a.account_no, a.product, l.loan_no,
             s.staff_no, s.full_name as staff_name, b.code as branch_code, b.name as branch_name,
             o.type as orig_type, oa.product as orig_product, o.receipt_no as orig_receipt,
             r.receipt_no as rev_receipt, r.business_date::text as rev_date
      from transactions t
      left join members m on m.id = t.member_id
      left join accounts a on a.id = t.account_id
      left join loans l on l.id = t.loan_id
      left join staff s on s.id = t.posted_by_staff_id
      join branches b on b.id = t.branch_id
      left join transactions o on o.id = t.reversal_of_txn_id
      left join accounts oa on oa.id = o.account_id
      left join transactions r on r.reversal_of_txn_id = t.id
      where t.business_date = ${date} and t.status in ${MOVED}
      order by t.posted_at, length(t.txn_no), t.txn_no`);
    return rows.map((r) => {
      const original = r.orig_type ? { type: r.orig_type, product: r.orig_product } : null;
      const amount = n(r.amount_paise);
      return {
        txnNo: r.txn_no,
        time: formatTime(new Date(r.posted_at), this.clock.timeZone),
        postedAt: new Date(r.posted_at).toISOString(),
        voucher: r.receipt_no ?? r.txn_no,
        member: r.member_no ? { memberNo: r.member_no, fullName: r.full_name! } : null,
        head: headOf({ type: r.type, product: r.product, original }),
        detail: voucherDetail({ type: r.type, product: r.product, original, mode: r.mode, loanNo: r.loan_no, accountNo: r.account_no, originalVoucher: r.orig_receipt }),
        mode: r.mode,
        receiptPaise: r.direction === 'in' ? amount : 0,
        paymentPaise: r.direction === 'out' ? amount : 0,
        staff: r.staff_no ? { staffNo: r.staff_no, fullName: r.staff_name! } : null,
        branch: { code: r.branch_code, name: r.branch_name },
        reversed: r.status === 'reversed' && r.rev_date ? { voucher: r.rev_receipt, date: r.rev_date } : null,
      };
    });
  }

  private async staffName(id: string | null) {
    if (!id) return null;
    const [s] = await this.rows<{ staff_no: string; full_name: string }>(sql`select staff_no, full_name from staff where id = ${id}`);
    return { staffNo: s.staff_no, fullName: s.full_name };
  }

  private async days(today: IsoDate, selected: IsoDate) {
    const from = addDays(today, -DAYS_BACK);
    const rows = await this.rows<{ date: string; entries: string; status: DayBookStatus | null }>(sql`
      with d as (
        select business_date, count(*) as n from transactions
        where business_date between ${from} and ${today} and status in ${MOVED} group by business_date
      )
      select coalesce(d.business_date, b.business_date)::text as date, coalesce(d.n, 0) as entries, b.status
      from d full outer join (select * from day_books where business_date between ${from} and ${today}) b on b.business_date = d.business_date
      order by 1 desc`);
    const out = rows.map((r) => ({ date: r.date, label: formatDayLabel(r.date), status: r.status ?? ('open' as const), entries: n(r.entries) }));
    for (const d of [today, selected]) {
      if (!out.some((x) => x.date === d)) out.push({ date: d, label: formatDayLabel(d), status: (await this.row(d))?.status ?? 'open', entries: d === selected ? -1 : 0 });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
  }

  /** The day book screen: vouchers (filtered), cash position (society-wide), sign-off and what the caller can do. */
  async get(q: DayBookQuery, auth: AuthContext): Promise<DayBook> {
    const today = this.clock.today();
    const date = q.date ?? today;
    const [all, cash, row, prev, branches] = await Promise.all([
      this.entries(date),
      this.cashPosition(date),
      this.row(date),
      this.rows<{ date: string; status: DayBookStatus; counted: string | null }>(
        // The last earlier day with entries or a day book (its closing is this day's opening).
        sql`select x.d::text as date, coalesce(b.status, 'open') as status, b.counted_cash_paise as counted
            from (select greatest((select max(business_date) from transactions where business_date < ${date} and status in ${MOVED}),
                                  (select max(business_date) from day_books where business_date < ${date})) as d) x
            left join day_books b on b.business_date = x.d where x.d is not null`,
      ),
      this.rows<{ code: string; name: string }>(sql`select code, name from branches where active order by sort_order, name`),
    ]);
    const entries = all.filter(
      (e) => (!q.branch || e.branch.code === q.branch) && (!q.staff || e.staff?.staffNo === q.staff) && (!q.head || e.head === q.head) && (!q.cashOnly || e.mode === 'cash'),
    );
    const sum = (list: Entry[], f: (e: Entry) => number) => list.reduce((s, e) => s + f(e), 0);
    const ins = entries.filter((e) => e.receiptPaise > 0);
    const outs = entries.filter((e) => e.paymentPaise > 0);
    const status: DayBookStatus = row?.status ?? 'open';
    const tz = this.clock.timeZone;
    const [countedBy, approvedBy, reopenedBy] = await Promise.all([this.staffName(row?.countedByStaffId ?? null), this.staffName(row?.approvedByStaffId ?? null), this.staffName(row?.reopenedByStaffId ?? null)]);
    const days = await this.days(today, date);
    const selectedDay = days.find((d) => d.date === date)!;
    if (selectedDay.entries < 0) selectedDay.entries = all.length;
    const staffSeen = new Map<string, { staffNo: string; fullName: string }>();
    all.forEach((e) => e.staff && staffSeen.set(e.staff.staffNo, e.staff));
    const p = prev[0];

    return {
      date,
      label: formatDayLabel(date),
      isToday: date === today,
      status,
      closedAt: status === 'approved' && row?.approvedAt ? formatTime(row.approvedAt, tz) : null,
      closedBy: status === 'approved' ? (approvedBy?.fullName ?? null) : null,
      filters: { branch: q.branch ?? null, staff: q.staff ?? null, head: q.head ?? null, cashOnly: !!q.cashOnly },
      cash: { ...cash, countedPaise: row?.countedCashPaise ?? null, differencePaise: row?.countedCashPaise != null ? row.countedCashPaise - cash.expectedClosingPaise : null },
      previous: p ? { date: p.date, label: formatDayLabel(p.date), status: p.status, countedPaise: p.counted == null ? null : n(p.counted) } : null,
      receipts: { totalPaise: sum(ins, (e) => e.receiptPaise), count: ins.length, cashPaise: sum(ins.filter((e) => e.mode === 'cash'), (e) => e.receiptPaise) },
      payments: { totalPaise: sum(outs, (e) => e.paymentPaise), count: outs.length, cashPaise: sum(outs.filter((e) => e.mode === 'cash'), (e) => e.paymentPaise) },
      entries,
      totalsByHead: DAY_HEADS.map((head) => {
        const h = entries.filter((e) => e.head === head);
        return {
          head,
          receiptsPaise: sum(h, (e) => e.receiptPaise),
          receiptsCount: h.filter((e) => e.receiptPaise > 0).length,
          paymentsPaise: sum(h, (e) => e.paymentPaise),
          paymentsCount: h.filter((e) => e.paymentPaise > 0).length,
        };
      }),
      signOff: {
        counted:
          row?.countedAt && countedBy
            ? {
                by: countedBy,
                at: formatDateTime(row.countedAt, tz),
                countedPaise: row.countedCashPaise!,
                expectedPaise: row.expectedClosingPaise,
                differencePaise: row.differencePaise!,
                differenceText: differenceText(row.differencePaise!),
                note: row.countNote,
              }
            : null,
        approved: status === 'approved' && approvedBy && row?.approvedAt ? { by: approvedBy, at: formatDateTime(row.approvedAt, tz), otpVerified: true, note: row.approvalNote } : null,
        reopened: row?.reopenedAt && reopenedBy ? { by: reopenedBy, at: formatDateTime(row.reopenedAt, tz), reason: row.reopenReason ?? '' } : null,
      },
      options: { days, branches, staff: [...staffSeen.values()].sort((a, b) => a.fullName.localeCompare(b.fullName)), heads: [...DAY_HEADS] },
      can: dayActions(status, date, today, { count: auth.permissions.has('cash.post') && auth.permissions.has('reports.view'), superAdmin: auth.permissions.has('superadmin') }),
    };
  }

  async exportCsv(q: DayBookQuery, auth: AuthContext) {
    const b = await this.get(q, auth);
    return {
      filename: `day-book-${b.date}.csv`,
      csv: toCsv([
        ['Time', 'Voucher', 'Member A/c', 'Member', 'Head', 'Detail', 'Mode', 'Receipt (₹)', 'Payment (₹)', 'Staff', 'Branch'],
        ...b.entries.map((e) => [e.time, e.voucher, e.member?.memberNo, e.member?.fullName, e.head, e.detail, e.mode, e.receiptPaise ? e.receiptPaise / 100 : '', e.paymentPaise ? e.paymentPaise / 100 : '', e.staff?.fullName, e.branch.name]),
      ]),
    };
  }

  private actor(auth: AuthContext) {
    return { type: 'staff' as const, id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleCode };
  }

  /** The cashier's count of all the cash in hand. Can be entered again until the day is approved. */
  async count(date: IsoDate, input: { countedCashPaise: number; note?: string }, auth: AuthContext, meta: RequestMeta) {
    this.checkDate(date);
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`insert into day_books (id, business_date, status, opening_cash_paise, cash_in_paise, cash_out_paise, expected_closing_paise)
        values (${uuidv7()}, ${date}, 'open', 0, 0, 0, 0) on conflict (business_date) do nothing`);
      const row = (await this.row(date, tx, true))!;
      if (row.status === 'approved') throw dayClosed(date);
      const cash = await this.cashPosition(date, tx);
      const difference = input.countedCashPaise - cash.expectedClosingPaise;
      const note = input.note?.trim() || null;
      if (difference !== 0 && (note?.length ?? 0) < 5) throw new FieldErrors({ note: "Say why the cash doesn't match (at least 5 characters)" });
      const now = this.clock.now();
      await tx
        .update(dayBooks)
        .set({ status: 'counted', openingCashPaise: cash.openingPaise, cashInPaise: cash.inPaise, cashOutPaise: cash.outPaise, expectedClosingPaise: cash.expectedClosingPaise, countedCashPaise: input.countedCashPaise, differencePaise: difference, countNote: note, countedByStaffId: auth.staff.id, countedAt: now, updatedAt: now })
        .where(eq(dayBooks.id, row.id));
      await this.audit.record(
        {
          action: 'daybook.counted',
          module: 'daybook',
          actor: this.actor(auth),
          record: { type: 'day_book', id: date },
          after: { countedPaise: input.countedCashPaise, expectedPaise: cash.expectedClosingPaise, differencePaise: difference, note },
          request: meta,
        },
        tx,
      );
      // N19: the day book is ready for the super admin.
      await this.notify.emit(tx, { type: 'daybook.counted', date, countedPaise: input.countedCashPaise, differenceText: differenceText(difference), byName: auth.staff.fullName });
    });
    return this.get({ date, cashOnly: false }, auth);
  }

  /** The super admin's approval with a code: closes the day (DayLock refuses postings to it). */
  async approve(date: IsoDate, input: { challengeId: string; otp: string; note?: string }, auth: AuthContext, meta: RequestMeta) {
    this.checkDate(date);
    const before = await this.row(date);
    if (before?.status === 'approved') throw dayClosed(date);
    if (before?.status !== 'counted') throw notCounted();
    await this.approvals.confirm(input.challengeId, input.otp, { action: 'daybook.approve', recordId: date, amountPaise: before.countedCashPaise! }, auth);
    await this.db.transaction(async (tx) => {
      const row = (await this.row(date, tx, true))!; // waits for postings already running (they hold a share lock)
      if (row.status !== 'counted' || row.countedCashPaise !== before.countedCashPaise) throw notCounted();
      const cash = await this.cashPosition(date, tx);
      if (cash.expectedClosingPaise !== row.expectedClosingPaise) throw changed(cash.expectedClosingPaise);
      const now = this.clock.now();
      await tx
        .update(dayBooks)
        .set({ status: 'approved', approvedByStaffId: auth.staff.id, approvedAt: now, approvalNote: input.note?.trim() || null, updatedAt: now })
        .where(eq(dayBooks.id, row.id));
      await this.audit.record(
        {
          action: 'daybook.approved',
          module: 'daybook',
          actor: this.actor(auth),
          record: { type: 'day_book', id: date },
          otpVerified: true,
          after: { closingPaise: row.countedCashPaise, differencePaise: row.differencePaise },
          request: meta,
        },
        tx,
      );
      if (row.countedByStaffId && row.countedByStaffId !== auth.staff.id) {
        await this.notify.emit(tx, { type: 'daybook.approved', date, countedById: row.countedByStaffId, closingPaise: row.countedCashPaise!, byName: auth.staff.fullName });
      }
    });
    return this.get({ date, cashOnly: false }, auth);
  }

  /** Today's closed day opened again (with a reason and a code) so more entries can be posted; the count must be done again. */
  async reopen(date: IsoDate, input: { challengeId: string; otp: string; reason: string }, auth: AuthContext, meta: RequestMeta) {
    const before = await this.row(this.checkDate(date));
    if (before?.status !== 'approved') throw notClosed(date);
    if (date !== this.clock.today()) throw pastDay();
    await this.approvals.confirm(input.challengeId, input.otp, { action: 'daybook.reopen', recordId: date, amountPaise: before.countedCashPaise! }, auth);
    await this.db.transaction(async (tx) => {
      const row = await this.row(date, tx, true);
      if (row?.status !== 'approved') throw notClosed(date);
      const now = this.clock.now();
      await tx
        .update(dayBooks)
        .set({
          status: 'open',
          countedCashPaise: null,
          differencePaise: null,
          countNote: null,
          countedByStaffId: null,
          countedAt: null,
          approvedByStaffId: null,
          approvedAt: null,
          approvalNote: null,
          reopenedByStaffId: auth.staff.id,
          reopenedAt: now,
          reopenReason: input.reason,
          updatedAt: now,
        })
        .where(eq(dayBooks.id, row.id));
      await this.audit.record(
        {
          action: 'daybook.reopened',
          module: 'daybook',
          actor: this.actor(auth),
          record: { type: 'day_book', id: date },
          otpVerified: true,
          reason: input.reason,
          before: { status: 'approved', closingPaise: row.countedCashPaise, approvedAt: row.approvedAt },
          request: meta,
        },
        tx,
      );
    });
    return this.get({ date, cashOnly: false }, auth);
  }

  /** For other modules (notifications, dashboard): the status of a day. */
  async status(date: IsoDate): Promise<DayBookStatus> {
    return (await this.row(date))?.status ?? 'open';
  }

}
