import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { addMonths, type IsoDate } from '../../common/dates';
import { AppError, FieldErrors } from '../../common/errors';
import { rupees } from '../../common/money';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { accounts } from '../accounts/accounts.schema';
import { ApprovalsService } from '../approvals/approvals.service';
import { AuditService } from '../audit/audit.service';
import type { Leg } from '../cash/ledger-rules';
import { PostingService, type PostingMeta } from '../cash/posting.service';
import { assertMayHandle, postingActor } from '../cash/receipt';
import { members } from '../members/members.schema';
import { Notify } from '../notifications/notify';
import { loanSchemes } from '../settings/settings.schema';
import { SocietyPolicy } from '../settings/society-policy';
import { staff } from '../staff/staff.schema';
import { partPayment, topUp, topUpLimit, type PartPaymentChoice, type ScheduleRow } from './emi';
import { loanChanges, type PlannedBlock } from './loan-changes.schema';
import { accountLiens, loanGuarantors, loanInstallments, loans } from './loans.schema';
import { LoansService } from './loans.service';

/** EMI days a top-up may move the loan to (the frontend's Top-up screen). */
export const TOP_UP_EMI_DAYS = [5, 10, 15, 20] as const;

export type PartPaymentInput = { amountPaise: number; choice: PartPaymentChoice; mode: 'cash' | 'upi' | 'cheque' | 'neft' | 'transfer'; reference?: string; sourceAccountNo?: string; remarks?: string; idempotencyKey?: string };
export type TopUpRequestInput = { amountPaise: number; months: number; emiDay: number; purpose: string };

type Loan = typeof loans.$inferSelect;
type Member = typeof members.$inferSelect;
type Instalment = typeof loanInstallments.$inferSelect;
type Change = typeof loanChanges.$inferSelect;

const CHOICE_TEXT: Record<PartPaymentChoice, string> = { reduce_emi: 'lower EMI', reduce_tenure: 'shorter loan' };

/** First EMI on a top-up's schedule: the next due month on the chosen day, never today or earlier. */
export function firstDueFor(nextDue: IsoDate, emiDay: number, today: IsoDate): IsoDate {
  const d = `${nextDue.slice(0, 8)}${String(emiDay).padStart(2, '0')}`;
  return d <= today ? addMonths(d, 1) : d;
}

/**
 * Changes to a running loan (upstream frontend Dec 2026): part-payment of principal (no charge; lower EMI or
 * shorter loan) and top-up (more money on the same loan, approved by the super admin with a code). Both replace
 * the unpaid instalments with a new schedule worked out by `emi.ts`, the same maths as the screens.
 */
@Injectable()
export class LoanChangesService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
    @Inject(PostingService) private readonly posting: PostingService,
    @Inject(LoansService) private readonly loans: LoansService,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(Notify) private readonly notify: Notify,
  ) {}

  onModuleInit() {
    this.approvals.register('loan.top_up', {
      permission: 'superadmin',
      describe: async (ref) => {
        const { change, loan, member } = await this.topUpByRef(ref);
        if (change.status !== 'pending') throw this.notPending(change.ref!);
        return { recordId: change.ref!, amountPaise: change.amountPaise, text: `Top-up ${loan.loanNo} — ${member.fullName} · ${rupees(change.amountPaise)} more · ${change.months} months` };
      },
    });
  }

  // ── Shared ──────────────────────────────────────────────────────────────────────────────────
  private notRunning(loanNo: string) {
    return new AppError(HttpStatus.CONFLICT, 'LOAN_NOT_RUNNING', `${loanNo} isn't running.`);
  }

  private notPending(ref: string) {
    return new AppError(HttpStatus.CONFLICT, 'TOP_UP_NOT_PENDING', `Top-up ${ref} isn't waiting for approval.`);
  }

  private async running(loanNo: string) {
    const { loan, member } = await this.loans.loanWithMember(loanNo);
    if (loan.status !== 'active') throw this.notRunning(loan.loanNo);
    return { loan, member };
  }

  /** Where the loan stands today: the next unpaid EMI, what is overdue, how many EMIs are left. */
  private async position(loan: Loan, tx: DbOrTx = this.db, lock = false) {
    const q = tx.select().from(loanInstallments).where(eq(loanInstallments.loanId, loan.id)).orderBy(asc(loanInstallments.n));
    const rows: Instalment[] = await (lock ? q.for('update') : q);
    const today = this.clock.today();
    const unpaid = rows.filter((r) => r.paidPaise < r.emiPaise);
    const next = unpaid[0];
    const overdue = unpaid.filter((r) => r.dueDate <= today);
    return { rows, unpaid, next, overdue, today, monthsLeft: unpaid.length, endsOn: rows.at(-1)?.dueDate ?? null };
  }

  /** Dues first: a part-payment or a top-up never jumps an EMI that is due or half paid. */
  private assertNoDues(p: Awaited<ReturnType<LoanChangesService['position']>>, what: 'part_payment' | 'top_up') {
    if (p.overdue.length) {
      const them = p.overdue.length === 1 ? 'the overdue EMI' : `the ${p.overdue.length} overdue EMIs`;
      throw new AppError(HttpStatus.CONFLICT, 'LOAN_DUES', what === 'part_payment' ? `Collect ${them} first: a part-payment only goes to the principal.` : `Collect ${them} before a top-up.`);
    }
    if (p.next && p.next.paidPaise > 0) throw new AppError(HttpStatus.CONFLICT, 'LOAN_DUES', `EMI ${p.next.n} is part paid: collect the rest of it first.`);
  }

  /** Replaces the unpaid instalments from `fromN` on with a new schedule. */
  private async replaceSchedule(tx: DbOrTx, loanId: string, fromN: number, rows: ScheduleRow[]) {
    await tx.delete(loanInstallments).where(and(eq(loanInstallments.loanId, loanId), sql`${loanInstallments.n} >= ${fromN}`));
    if (rows.length) await tx.insert(loanInstallments).values(rows.map((r) => ({ loanId, n: r.n, dueDate: r.dueDate, emiPaise: r.emiPaise, principalPaise: r.principalPaise, interestPaise: r.interestPaise })));
  }

  private auditActor(auth: AuthContext) {
    return { type: 'staff' as const, id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleName };
  }

  // ── Part-payment ────────────────────────────────────────────────────────────────────────────
  /** The Part-payment screen: what is owed now, and (for an amount) both choices side by side. */
  async partPaymentScreen(loanNo: string, amountPaise?: number) {
    const { loan, member } = await this.running(loanNo);
    const p = await this.position(loan);
    const [sb] = await this.db.select().from(accounts).where(and(eq(accounts.memberId, member.id), eq(accounts.product, 'SB'), eq(accounts.status, 'active'))).limit(1);
    const option = (choice: PartPaymentChoice) => {
      const r = partPayment({ outstandingPaise: loan.principalOutstandingPaise, emiPaise: loan.emiPaise, monthsLeft: p.monthsLeft, amountPaise: amountPaise!, rateBp: loan.rateBp, choice, nextDueDate: p.next.dueDate, nextN: p.next.n });
      return { outstandingAfterPaise: r.outstandingPaise, emiPaise: r.emiPaise, monthsLeft: r.monthsLeft, endsOn: r.endsOn, interestSavedPaise: r.interestSavedPaise };
    };
    const quotable = !!p.next && !!amountPaise && amountPaise > 0 && amountPaise <= loan.principalOutstandingPaise;
    return {
      loanNo: loan.loanNo,
      outstandingPaise: loan.principalOutstandingPaise,
      emiPaise: loan.emiPaise,
      monthsLeft: p.monthsLeft,
      nextEmi: p.next ? { n: p.next.n, dueDate: p.next.dueDate } : null,
      endsOn: p.endsOn,
      overdueEmis: p.overdue.length,
      savings: sb ? { accountNo: sb.accountNo, availablePaise: sb.balancePaise - sb.blockedPaise } : null,
      options: quotable ? { reduce_emi: option('reduce_emi'), reduce_tenure: option('reduce_tenure') } : null,
    };
  }

  private async payer(input: Pick<PartPaymentInput, 'mode' | 'reference' | 'sourceAccountNo'>, member: Member) {
    if (input.mode === 'transfer') {
      const [sb] = input.sourceAccountNo ? await this.db.select().from(accounts).where(eq(accounts.accountNo, input.sourceAccountNo.toUpperCase())) : [];
      if (!sb || sb.memberId !== member.id || sb.product !== 'SB') throw new FieldErrors({ sourceAccountNo: "Pick one of the borrower's own savings accounts" });
      return sb;
    }
    if (input.mode !== 'cash' && (input.reference ?? '').trim().length < 4) throw new FieldErrors({ reference: input.mode === 'cheque' ? 'Enter the cheque number' : 'Enter the UPI / bank reference' });
    return null;
  }

  async takePartPayment(loanNo: string, input: PartPaymentInput, auth: AuthContext, meta: PostingMeta) {
    assertMayHandle(input.mode, auth);
    const { loan, member } = await this.running(loanNo);
    if (input.amountPaise > loan.principalOutstandingPaise) throw new FieldErrors({ amountPaise: `Up to ${rupees(loan.principalOutstandingPaise)} (the outstanding)` });
    const source = await this.payer(input, member);
    return this.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(loans).where(eq(loans.id, loan.id)).for('update');
      if (locked.status !== 'active') throw this.notRunning(loan.loanNo);
      const p = await this.position(locked, tx, true);
      this.assertNoDues(p, 'part_payment');
      if (input.amountPaise > locked.principalOutstandingPaise) throw new FieldErrors({ amountPaise: `Up to ${rupees(locked.principalOutstandingPaise)} (the outstanding)` });
      const res = partPayment({ outstandingPaise: locked.principalOutstandingPaise, emiPaise: locked.emiPaise, monthsLeft: p.monthsLeft, amountPaise: input.amountPaise, rateBp: locked.rateBp, choice: input.choice, nextDueDate: p.next.dueDate, nextN: p.next.n });

      const moneyIn: Omit<Leg, 'debitPaise' | 'creditPaise'> = input.mode === 'cash' ? { gl: 'CASH' } : source ? { gl: 'SB', accountId: source.id } : { gl: 'BANK' };
      const posted = await this.posting.postLoan(
        tx,
        {
          type: 'part_payment',
          mode: input.mode,
          amountPaise: input.amountPaise,
          memberId: member.id,
          loanId: locked.id,
          accountId: source?.id ?? null,
          legs: [
            { ...moneyIn, debitPaise: input.amountPaise, creditPaise: 0 },
            { gl: 'LOANS', loanId: locked.id, debitPaise: 0, creditPaise: input.amountPaise },
          ],
          narration: `Part-payment · ${locked.loanNo} · ${CHOICE_TEXT[input.choice]}`,
          reference: input.mode === 'cash' || input.mode === 'transfer' ? null : input.reference,
          remarks: input.remarks,
          idempotencyKey: input.idempotencyKey,
        },
        postingActor(auth),
        meta,
      );
      const closed = res.outstandingPaise === 0;
      await this.replaceSchedule(tx, locked.id, p.next.n, res.schedule);
      await tx
        .update(loans)
        .set({
          principalOutstandingPaise: res.outstandingPaise,
          ...(closed ? { status: 'closed' as const, closedOn: p.today, tenureMonths: p.next.n - 1 } : { emiPaise: res.emiPaise, tenureMonths: p.next.n - 1 + res.monthsLeft }),
        })
        .where(eq(loans.id, locked.id));
      if (closed) await this.loans.releaseLiens(tx, locked.id);
      const now = this.clock.now();
      await tx.insert(loanChanges).values({
        loanId: locked.id,
        kind: 'part_payment',
        status: 'done',
        amountPaise: input.amountPaise,
        choice: input.choice,
        nextN: p.next.n,
        outstandingBeforePaise: locked.principalOutstandingPaise,
        emiBeforePaise: locked.emiPaise,
        txnId: posted.txnId,
        requestedByStaffId: auth.staff.id,
        requestedAt: now,
        decidedByStaffId: auth.staff.id,
        decidedAt: now,
      });
      await this.audit.record(
        {
          action: closed ? 'loan.closed' : 'loan.part_payment',
          module: 'loans',
          actor: this.auditActor(auth),
          record: { type: 'loan', id: locked.loanNo },
          before: { outstandingPaise: locked.principalOutstandingPaise, emiPaise: locked.emiPaise, monthsLeft: p.monthsLeft },
          after: { txnNo: posted.txnNo, amountPaise: input.amountPaise, choice: input.choice, outstandingPaise: res.outstandingPaise, emiPaise: res.emiPaise, monthsLeft: res.monthsLeft },
          request: meta,
        },
        tx,
      );
      const sb = source ? posted.balances.get(source.id) : undefined;
      return {
        txnNo: posted.txnNo,
        receiptNo: posted.receiptNo!,
        postedAt: posted.postedAt.toISOString(),
        loanNo: locked.loanNo,
        amountPaise: input.amountPaise,
        choice: input.choice,
        mode: input.mode,
        reference: input.mode === 'cash' || input.mode === 'transfer' ? null : (input.reference ?? null),
        outstandingAfterPaise: res.outstandingPaise,
        emiPaise: res.emiPaise,
        monthsLeft: res.monthsLeft,
        endsOn: closed ? null : res.endsOn,
        interestSavedPaise: res.interestSavedPaise,
        closed,
        member: { memberNo: member.memberNo, fullName: member.fullName },
        sourceAccount: sb ? { accountNo: sb.accountNo, balanceAfterPaise: sb.afterPaise } : null,
        postedBy: { staffNo: auth.staff.staffNo, fullName: auth.staff.fullName },
      };
    });
  }

  // ── Top-up ──────────────────────────────────────────────────────────────────────────────────
  private async topUpByRef(ref: string) {
    const [row] = await this.db
      .select({ change: loanChanges, loan: loans, member: members })
      .from(loanChanges)
      .innerJoin(loans, eq(loans.id, loanChanges.loanId))
      .innerJoin(members, eq(members.id, loans.memberId))
      .where(and(eq(loanChanges.ref, ref.trim().toUpperCase()), eq(loanChanges.kind, 'top_up')));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', `No top-up ${ref}.`);
    return row;
  }

  private async scheme(loan: Loan) {
    const [s] = await this.db.select().from(loanSchemes).where(eq(loanSchemes.id, loan.schemeId));
    return s;
  }

  /** The loan's current guarantors and how much each has free, with the extra block planned from their freest accounts. */
  private async guarantorPlan(loan: Loan, blockEachPaise: number, tx: DbOrTx = this.db) {
    const people = await tx
      .select({ id: members.id, memberNo: members.memberNo, fullName: members.fullName })
      .from(loanGuarantors)
      .innerJoin(members, eq(members.id, loanGuarantors.guarantorMemberId))
      .where(and(eq(loanGuarantors.loanId, loan.id), eq(loanGuarantors.status, 'blocked')))
      .orderBy(asc(loanGuarantors.createdAt));
    const out = [];
    for (const g of people) {
      const accts = (
        await tx.execute<{ id: string; account_no: string; free: string }>(sql`
          select a.id, a.account_no,
                 a.balance_paise - a.blocked_paise - (select coalesce(sum(h.amount_paise), 0) from transactions h where h.account_id = a.id and h.status = 'pending_countersign') as free
          from accounts a where a.member_id = ${g.id} and a.status = 'active' and a.product in ('SB', 'CD', 'RD', 'FD')`)
      ).rows
        .map((a) => ({ id: a.id, accountNo: a.account_no, free: Number(a.free) }))
        .filter((a) => a.free > 0)
        .sort((a, b) => b.free - a.free || a.accountNo.localeCompare(b.accountNo));
      const freePaise = accts.reduce((s, a) => s + a.free, 0);
      const blocks: (PlannedBlock & { accountNo: string })[] = [];
      let left = blockEachPaise;
      for (const a of accts) {
        if (left <= 0) break;
        const take = Math.min(left, a.free);
        blocks.push({ guarantorMemberId: g.id, accountId: a.id, accountNo: a.accountNo, amountPaise: take });
        left -= take;
      }
      out.push({ ...g, freePaise, blocks, ok: left <= 0 });
    }
    return out;
  }

  private async view(change: Change, loanNo: string) {
    const ids = [change.requestedByStaffId, change.decidedByStaffId].filter((x): x is string => !!x);
    const people = ids.length ? await this.db.select({ id: staff.id, staffNo: staff.staffNo, fullName: staff.fullName }).from(staff).where(inArray(staff.id, ids)) : [];
    const who = (id: string | null) => {
      const s = people.find((x) => x.id === id);
      return s ? { staffNo: s.staffNo, fullName: s.fullName } : null;
    };
    const blockAccounts = change.blocks?.length ? await this.db.select({ id: accounts.id, accountNo: accounts.accountNo }).from(accounts).where(inArray(accounts.id, change.blocks.map((b) => b.accountId))) : [];
    return {
      id: change.ref!,
      loanNo,
      status: change.status,
      amountPaise: change.amountPaise,
      months: change.months!,
      emiDay: change.emiDay!,
      firstDueDate: change.firstDueDate!,
      purpose: change.purpose!,
      feePaise: change.feePaise!,
      blocks: (change.blocks ?? []).map((b) => ({ accountNo: blockAccounts.find((a) => a.id === b.accountId)?.accountNo ?? '', amountPaise: b.amountPaise })),
      requestedBy: who(change.requestedByStaffId),
      requestedAt: change.requestedAt.toISOString(),
      decidedBy: who(change.decidedByStaffId),
      decidedAt: change.decidedAt?.toISOString() ?? null,
    };
  }

  private async pendingTopUp(loanId: string, tx: DbOrTx = this.db) {
    const [c] = await tx.select().from(loanChanges).where(and(eq(loanChanges.loanId, loanId), eq(loanChanges.kind, 'top_up'), eq(loanChanges.status, 'pending'))).orderBy(desc(loanChanges.requestedAt)).limit(1);
    return c ?? null;
  }

  private async quoteFor(loan: Loan, p: Awaited<ReturnType<LoanChangesService['position']>>, amountPaise: number, months: number, emiDay: number) {
    const fees = await this.policy.loanFees();
    const firstDueDate = firstDueFor(p.next.dueDate, emiDay, p.today);
    const q = topUp({ outstandingPaise: loan.principalOutstandingPaise, amountPaise, months, rateBp: loan.rateBp, firstDueDate, nextN: p.next.n, feeBp: fees.processingFeeBp, feeMinPaise: fees.processingMinPaise });
    return { ...q, firstDueDate };
  }

  /** The Top-up screen: the limit, tenures, EMI days, the guarantors' free funds and (for an amount) a quote. */
  async topUpScreen(loanNo: string, q: { amountPaise?: number; months?: number; emiDay?: number }) {
    const { loan } = await this.running(loanNo);
    const p = await this.position(loan);
    const s = await this.scheme(loan);
    const fees = await this.policy.loanFees();
    const months = q.months && s.tenuresMonths.includes(q.months) ? q.months : (s.tenuresMonths.includes(36) ? 36 : s.tenuresMonths.at(-1)!);
    const emiDay = q.emiDay && (TOP_UP_EMI_DAYS as readonly number[]).includes(q.emiDay) ? q.emiDay : loan.emiDay;
    const quote = q.amountPaise && q.amountPaise > 0 && p.next ? await this.quoteFor(loan, p, q.amountPaise, months, emiDay) : null;
    const plan = await this.guarantorPlan(loan, quote?.blockEachPaise ?? 0);
    const pending = await this.pendingTopUp(loan.id);
    return {
      loanNo: loan.loanNo,
      outstandingPaise: loan.principalOutstandingPaise,
      emiPaise: loan.emiPaise,
      monthsLeft: p.monthsLeft,
      nextEmi: p.next ? { n: p.next.n, dueDate: p.next.dueDate } : null,
      overdueEmis: p.overdue.length,
      limitPaise: topUpLimit(loan.principalOutstandingPaise, s.maxAmountPaise),
      scheme: { code: s.code, name: s.name, tenuresMonths: s.tenuresMonths, maxAmountPaise: s.maxAmountPaise },
      emiDays: [...TOP_UP_EMI_DAYS],
      fee: { bp: fees.processingFeeBp, minPaise: fees.processingMinPaise },
      pending: pending ? await this.view(pending, loan.loanNo) : null,
      guarantors: plan.map((g) => ({ memberNo: g.memberNo, fullName: g.fullName, freePaise: g.freePaise, blocks: g.blocks.map((b) => ({ accountNo: b.accountNo, amountPaise: b.amountPaise })), ok: g.ok })),
      quote: quote
        ? { principalPaise: quote.principalPaise, emiPaise: quote.emiPaise, months, firstDueDate: quote.firstDueDate, feePaise: quote.feePaise, payoutPaise: quote.payoutPaise, blockEachPaise: quote.blockEachPaise, totalInterestPaise: quote.totalInterestPaise }
        : null,
    };
  }

  private async nextRef(tx: DbOrTx): Promise<string> {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('loan_changes.ref'))`);
    const year = this.clock.today().slice(0, 4);
    const [r] = (await tx.execute<{ n: number }>(sql`select coalesce(max(substring(ref from 10)::int), 0) + 1 as n from loan_changes where ref like ${`TOP-${year}-%`}`)).rows;
    return `TOP-${year}-${String(r.n).padStart(4, '0')}`;
  }

  async requestTopUp(loanNo: string, input: TopUpRequestInput, auth: AuthContext, meta: PostingMeta) {
    const { loan, member } = await this.running(loanNo);
    const s = await this.scheme(loan);
    const errors: Record<string, string> = {};
    const limit = topUpLimit(loan.principalOutstandingPaise, s.maxAmountPaise);
    if (input.amountPaise > limit) errors.amountPaise = limit > 0 ? `Up to ${rupees(limit)} more` : `${loan.loanNo} is at the ${s.name} scheme's maximum`;
    if (!s.tenuresMonths.includes(input.months)) errors.months = `Choose ${s.tenuresMonths.slice(0, -1).join(', ')} or ${s.tenuresMonths.at(-1)} months`;
    if (input.purpose.trim().length < 3) errors.purpose = 'Say what the money is for';
    if (Object.keys(errors).length) throw new FieldErrors(errors);
    const [sb] = await this.db.select().from(accounts).where(and(eq(accounts.memberId, member.id), eq(accounts.product, 'SB'), eq(accounts.status, 'active'))).limit(1);
    if (!sb) throw new FieldErrors({ amountPaise: `${member.fullName} has no savings account for the payout: open one first` });

    const created = await this.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(loans).where(eq(loans.id, loan.id)).for('update');
      if (locked.status !== 'active') throw this.notRunning(loan.loanNo);
      const p = await this.position(locked, tx);
      this.assertNoDues(p, 'top_up');
      const quote = await this.quoteFor(locked, p, input.amountPaise, input.months, input.emiDay);
      const plan = await this.guarantorPlan(locked, quote.blockEachPaise, tx);
      const short = plan.find((g) => !g.ok);
      if (short) throw new FieldErrors({ guarantors: `${short.fullName} has only ${rupees(short.freePaise)} free; ${rupees(quote.blockEachPaise)} more must be blocked` });
      await tx.update(loanChanges).set({ status: 'cancelled', decidedByStaffId: auth.staff.id, decidedAt: this.clock.now() }).where(and(eq(loanChanges.loanId, locked.id), eq(loanChanges.kind, 'top_up'), eq(loanChanges.status, 'pending')));
      const ref = await this.nextRef(tx);
      const [row] = await tx
        .insert(loanChanges)
        .values({
          ref,
          loanId: locked.id,
          kind: 'top_up',
          status: 'pending',
          amountPaise: input.amountPaise,
          months: input.months,
          emiDay: input.emiDay,
          firstDueDate: quote.firstDueDate,
          purpose: input.purpose.trim(),
          feePaise: quote.feePaise,
          nextN: p.next.n,
          outstandingBeforePaise: locked.principalOutstandingPaise,
          emiBeforePaise: locked.emiPaise,
          blocks: plan.flatMap((g) => g.blocks.map(({ guarantorMemberId, accountId, amountPaise }) => ({ guarantorMemberId, accountId, amountPaise }))),
          requestedByStaffId: auth.staff.id,
          requestedAt: this.clock.now(),
        })
        .returning();
      await this.audit.record({ action: 'loan.top_up_requested', module: 'loans', actor: this.auditActor(auth), record: { type: 'loan', id: locked.loanNo }, after: { ref, amountPaise: input.amountPaise, months: input.months, emiDay: input.emiDay }, request: meta }, tx);
      await this.notify.emit(tx, { type: 'loan.top_up_requested', loanNo: locked.loanNo, ref, memberName: member.fullName, amountPaise: input.amountPaise, months: input.months, byName: auth.staff.fullName, byStaffId: auth.staff.id });
      return { row, quote };
    });
    return { ...(await this.view(created.row, loan.loanNo)), payoutPaise: created.quote.payoutPaise, emiPaise: created.quote.emiPaise, principalPaise: created.quote.principalPaise };
  }

  async cancelTopUp(loanNo: string, ref: string, auth: AuthContext, meta: PostingMeta) {
    const { change, loan } = await this.topUpByRef(ref);
    if (loan.loanNo !== loanNo.toUpperCase()) throw new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', `No top-up ${ref} on ${loanNo}.`);
    if (change.status !== 'pending') throw this.notPending(change.ref!);
    await this.db.transaction(async (tx) => {
      await tx.update(loanChanges).set({ status: 'cancelled', decidedByStaffId: auth.staff.id, decidedAt: this.clock.now() }).where(eq(loanChanges.id, change.id));
      await this.audit.record({ action: 'loan.top_up_cancelled', module: 'loans', actor: this.auditActor(auth), record: { type: 'loan', id: loan.loanNo }, after: { ref: change.ref }, request: meta }, tx);
    });
    return { id: change.ref!, status: 'cancelled' as const };
  }

  async approveTopUp(loanNo: string, ref: string, input: { challengeId: string; otp: string }, auth: AuthContext, meta: PostingMeta) {
    const { change, loan, member } = await this.topUpByRef(ref);
    if (loan.loanNo !== loanNo.toUpperCase()) throw new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', `No top-up ${ref} on ${loanNo}.`);
    if (change.status !== 'pending') throw this.notPending(change.ref!);
    await this.approvals.confirm(input.challengeId, input.otp, { action: 'loan.top_up', recordId: change.ref!, amountPaise: change.amountPaise }, auth);
    const [sb] = await this.db.select().from(accounts).where(and(eq(accounts.memberId, member.id), eq(accounts.product, 'SB'), eq(accounts.status, 'active'))).limit(1);
    if (!sb) throw new FieldErrors({ amountPaise: `${member.fullName} has no savings account for the payout: open one first` });

    return this.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(loans).where(eq(loans.id, loan.id)).for('update');
      if (locked.status !== 'active') throw this.notRunning(loan.loanNo);
      const [current] = await tx.select().from(loanChanges).where(eq(loanChanges.id, change.id)).for('update');
      if (current.status !== 'pending') throw this.notPending(change.ref!);
      const p = await this.position(locked, tx, true);
      this.assertNoDues(p, 'top_up');
      // Worked out again on today's outstanding (an EMI may have been paid since the request).
      const q = await this.quoteFor(locked, p, current.amountPaise, current.months!, current.emiDay!);

      // The guarantors' extra blocks, checked again now.
      for (const b of current.blocks ?? []) {
        const [a] = await tx.select().from(accounts).where(eq(accounts.id, b.accountId)).for('update');
        if (a.status !== 'active' || a.balancePaise - a.blockedPaise < b.amountPaise) throw new AppError(HttpStatus.CONFLICT, 'GUARANTOR_FUNDS', `${a.accountNo} no longer has ${rupees(b.amountPaise)} free to block. Withdraw the request and send it again.`);
        await tx.insert(accountLiens).values({ accountId: a.id, loanId: locked.id, guarantorMemberId: b.guarantorMemberId, amountPaise: b.amountPaise, createdByStaffId: auth.staff.id });
        await tx.update(accounts).set({ blockedPaise: sql`${accounts.blockedPaise} + ${b.amountPaise}` }).where(eq(accounts.id, a.id));
      }

      const posted = await this.posting.postLoan(
        tx,
        {
          type: 'disbursal',
          mode: 'transfer',
          amountPaise: current.amountPaise,
          memberId: member.id,
          loanId: locked.id,
          accountId: sb.id,
          legs: [
            { gl: 'LOANS', loanId: locked.id, debitPaise: current.amountPaise, creditPaise: 0 },
            { gl: 'SB', accountId: sb.id, debitPaise: 0, creditPaise: q.payoutPaise },
            { gl: 'FEE_INCOME', debitPaise: 0, creditPaise: q.feePaise },
          ],
          narration: `Top-up ${current.ref} · ${locked.loanNo} · fee ${rupees(q.feePaise)} deducted`,
        },
        postingActor(auth),
        meta,
      );
      await this.replaceSchedule(tx, locked.id, p.next.n, q.schedule);
      await tx
        .update(loans)
        .set({ principalPaise: locked.principalPaise + current.amountPaise, principalOutstandingPaise: q.principalPaise, emiPaise: q.emiPaise, tenureMonths: p.next.n - 1 + current.months!, emiDay: current.emiDay! })
        .where(eq(loans.id, locked.id));
      const now = this.clock.now();
      await tx.update(loanChanges).set({ status: 'approved', feePaise: q.feePaise, firstDueDate: q.firstDueDate, nextN: p.next.n, outstandingBeforePaise: locked.principalOutstandingPaise, emiBeforePaise: locked.emiPaise, txnId: posted.txnId, decidedByStaffId: auth.staff.id, decidedAt: now }).where(eq(loanChanges.id, current.id));
      await this.audit.record(
        {
          action: 'loan.top_up_approved',
          module: 'loans',
          actor: this.auditActor(auth),
          record: { type: 'loan', id: locked.loanNo },
          before: { outstandingPaise: locked.principalOutstandingPaise, emiPaise: locked.emiPaise },
          after: { ref: current.ref, voucherNo: posted.receiptNo, amountPaise: current.amountPaise, payoutPaise: q.payoutPaise, outstandingPaise: q.principalPaise, emiPaise: q.emiPaise, months: current.months },
          otpVerified: true,
          request: meta,
        },
        tx,
      );
      const after = posted.balances.get(sb.id);
      return {
        id: current.ref!,
        status: 'approved' as const,
        loanNo: locked.loanNo,
        voucherNo: posted.receiptNo!,
        txnNo: posted.txnNo,
        amountPaise: current.amountPaise,
        feePaise: q.feePaise,
        payoutPaise: q.payoutPaise,
        account: after ? { accountNo: after.accountNo, balanceAfterPaise: after.afterPaise } : null,
        principalOutstandingPaise: q.principalPaise,
        emiPaise: q.emiPaise,
        monthsLeft: current.months!,
        firstDueDate: q.firstDueDate,
      };
    });
  }

  /** How each change moved the balance just before instalment `nextN` (for the schedule's balance column). */
  async stepsOf(loanId: string) {
    const rows = await this.db
      .select({ kind: loanChanges.kind, nextN: loanChanges.nextN, amountPaise: loanChanges.amountPaise })
      .from(loanChanges)
      .where(and(eq(loanChanges.loanId, loanId), inArray(loanChanges.status, ['done', 'approved'])));
    return rows.map((c) => ({ nextN: c.nextN, deltaPaise: c.kind === 'part_payment' ? c.amountPaise : -c.amountPaise }));
  }

  /** Part-payments and top-ups of a loan for its detail page, newest first. */
  async changesOf(loanId: string) {
    const rows = await this.db
      .select({ c: loanChanges, receiptNo: sql<string | null>`(select t.receipt_no from transactions t where t.id = ${loanChanges.txnId})`, staffNo: staff.staffNo, staffName: staff.fullName })
      .from(loanChanges)
      .innerJoin(staff, eq(staff.id, loanChanges.requestedByStaffId))
      .where(eq(loanChanges.loanId, loanId))
      .orderBy(desc(loanChanges.requestedAt));
    return rows.map(({ c, receiptNo, staffNo, staffName }) => ({
      kind: c.kind,
      id: c.ref ?? receiptNo ?? c.id,
      status: c.status,
      amountPaise: c.amountPaise,
      choice: c.choice,
      months: c.months,
      receiptNo,
      at: c.requestedAt.toISOString(),
      by: { staffNo, fullName: staffName },
    }));
  }
}
