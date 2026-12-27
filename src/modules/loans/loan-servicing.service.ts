import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { toCsv } from '../../common/csv';
import { daysBetween } from '../../common/dates';
import { AppError, FieldErrors } from '../../common/errors';
import { rupees } from '../../common/money';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { accounts } from '../accounts/accounts.schema';
import { AuditService } from '../audit/audit.service';
import { loanAllocations, transactions } from '../cash/cash.schema';
import { journalLegs } from '../cash/ledger-rules';
import { PostingService, type PostingMeta } from '../cash/posting.service';
import { assertMayHandle, postingActor } from '../cash/receipt';
import { members } from '../members/members.schema';
import { SocietyPolicy } from '../settings/society-policy';
import { allocatePayment, emiLabel, lateFeeOwed, remainingOf, type Allocation, type InstalmentDue, type LateFeePolicy } from './loans-rules';
import { loanInstallments, loans } from './loans.schema';
import { LoansService } from './loans.service';

export type PayInput = { amountPaise: number; mode: 'cash' | 'upi' | 'cheque' | 'neft' | 'transfer'; reference?: string; sourceAccountNo?: string; remarks?: string; idempotencyKey?: string };
type Loan = typeof loans.$inferSelect;
type Member = typeof members.$inferSelect;

const wholeRupees = (paise: number) => Math.round(paise / 100) * 100;

/**
 * Loan servicing (PRD §5.15, §5.18, §5.19, §6.4): what is due, collecting EMIs (late fee → interest →
 * principal, oldest first; part payments), closing the loan and releasing guarantor funds when it
 * is repaid, foreclosure, the loan's transactions, and undoing an EMI that is reversed.
 */
@Injectable()
export class LoanServicingService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
    @Inject(PostingService) private readonly posting: PostingService,
    @Inject(LoansService) private readonly loans: LoansService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.posting.onReverse('emi', (tx, txn) => this.undoEmi(tx, txn));
  }

  private async running(loanNo: string) {
    const { loan, member } = await this.loans.loanWithMember(loanNo);
    if (loan.status !== 'active') throw this.notRunning(loan.loanNo);
    return { loan, member };
  }

  private notRunning(loanNo: string) {
    return new AppError(HttpStatus.CONFLICT, 'LOAN_NOT_RUNNING', `${loanNo} isn't running.`);
  }

  /** The schedule, with the late fee each instalment has already paid (a late fee is charged once). */
  private async instalments(loanId: string, tx: DbOrTx = this.db, lock = false): Promise<InstalmentDue[]> {
    const q = tx.select().from(loanInstallments).where(eq(loanInstallments.loanId, loanId)).orderBy(asc(loanInstallments.n));
    const rows = await (lock ? q.for('update') : q);
    const fees = await tx
      .select({ n: loanAllocations.installmentN, paid: sql<string>`sum(${loanAllocations.lateFeePaise})` })
      .from(loanAllocations)
      .innerJoin(transactions, eq(transactions.id, loanAllocations.txnId))
      .where(and(eq(loanAllocations.loanId, loanId), eq(transactions.status, 'completed')))
      .groupBy(loanAllocations.installmentN);
    const paid = new Map(fees.map((f) => [f.n, Number(f.paid)]));
    return rows.map((r) => ({ ...r, lateFeePaidPaise: paid.get(r.n) ?? 0 }));
  }

  private async lateFeePolicy(): Promise<LateFeePolicy> {
    const { lateFeeBp, lateFeeGraceDays } = await this.policy.loanFees();
    return { lateFeeBp, lateFeeGraceDays };
  }

  /** "Collect EMI" (PRD §5.18): the next EMI, what is overdue with its late fees, and the most that can be paid. */
  async due(loanNo: string) {
    const { loan } = await this.running(loanNo);
    const today = this.clock.today();
    const rows = await this.instalments(loan.id);
    const fees = await this.lateFeePolicy();
    const unpaid = rows.filter((r) => r.paidPaise < r.emiPaise);
    const overdue = unpaid.filter((r) => r.dueDate < today);
    const dueNow = unpaid.filter((r) => r.dueDate <= today);
    const lateFee = overdue.reduce((s, r) => s + lateFeeOwed(r, today, fees), 0);
    const next = unpaid[0];
    const owedNow = dueNow.reduce((s, r) => s + r.emiPaise - r.paidPaise, 0);
    return {
      loanNo: loan.loanNo,
      nextEmi: { n: next.n, dueDate: next.dueDate, emiPaise: next.emiPaise, paidPaise: next.paidPaise, of: loan.tenureMonths },
      overdueEmis: overdue.length,
      overduePaise: overdue.reduce((s, r) => s + r.emiPaise - r.paidPaise, 0),
      lateFeePaise: lateFee,
      duePaise: (owedNow || next.emiPaise - next.paidPaise) + lateFee,
      maxPaise: allocatePayment(0, rows, today, fees).maxPaise,
      principalOutstandingPaise: loan.principalOutstandingPaise,
    };
  }

  /** Paying from the borrower's own savings (transfer); other non-cash modes need their reference. */
  private async payerAccount(input: Pick<PayInput, 'mode' | 'reference' | 'sourceAccountNo'>, member: Member) {
    if (input.mode === 'transfer') {
      const [sb] = input.sourceAccountNo ? await this.db.select().from(accounts).where(eq(accounts.accountNo, input.sourceAccountNo.toUpperCase())) : [];
      if (!sb || sb.memberId !== member.id || sb.product !== 'SB') throw new FieldErrors({ sourceAccountNo: "Pick one of the borrower's own savings accounts" });
      return sb;
    }
    if (input.mode !== 'cash' && (input.reference ?? '').trim().length < 4) throw new FieldErrors({ reference: input.mode === 'cheque' ? 'Enter the cheque number' : 'Enter the UPI / bank reference' });
    return null;
  }

  async collect(loanNo: string, input: PayInput, auth: AuthContext, meta: PostingMeta) {
    assertMayHandle(input.mode, auth);
    const { loan, member } = await this.running(loanNo);
    const source = await this.payerAccount(input, member);
    const fees = await this.lateFeePolicy();
    return this.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(loans).where(eq(loans.id, loan.id)).for('update');
      if (locked.status !== 'active') throw this.notRunning(loan.loanNo);
      const rows = await this.instalments(loan.id, tx, true);
      const a = allocatePayment(input.amountPaise, rows, this.clock.today(), fees);
      if (a.leftoverPaise > 0) throw new FieldErrors({ amountPaise: `At most ${rupees(a.maxPaise)} can be paid on this loan — use foreclosure to close it` });
      return this.applyPayment(tx, locked, member, rows, a.allocations, input, source, auth, meta, 'emi');
    });
  }

  /** Posts the money and moves the instalments, the outstanding and (when repaid) the loan's status. */
  private async applyPayment(tx: DbOrTx, loan: Loan, member: Member, rows: InstalmentDue[], allocations: Allocation[], input: PayInput, source: typeof accounts.$inferSelect | null, auth: AuthContext, meta: PostingMeta, kind: 'emi' | 'foreclosure') {
    const sum = (k: 'lateFeePaise' | 'interestPaise' | 'principalPaise') => allocations.reduce((s, x) => s + x[k], 0);
    const totals = { lateFeePaise: sum('lateFeePaise'), interestPaise: sum('interestPaise'), principalPaise: sum('principalPaise') };
    const amountPaise = totals.lateFeePaise + totals.interestPaise + totals.principalPaise;
    const ns = allocations.map((x) => x.n);
    const posted = await this.posting.postLoan(
      tx,
      {
        type: 'emi',
        mode: input.mode,
        amountPaise,
        memberId: member.id,
        loanId: loan.id,
        accountId: source?.id ?? null,
        legs: journalLegs({ type: 'emi', mode: input.mode, amountPaise, loanId: loan.id, sourceAccountId: source?.id ?? null, allocation: totals }),
        narration: kind === 'foreclosure' ? `Foreclosure · ${loan.loanNo}` : `EMI ${ns.length > 1 ? `${ns[0]}–${ns.at(-1)}` : ns[0]} · ${loan.loanNo}`,
        reference: input.mode === 'cash' || input.mode === 'transfer' ? null : input.reference,
        remarks: input.remarks,
        idempotencyKey: input.idempotencyKey,
      },
      postingActor(auth),
      meta,
    );
    const today = this.clock.today();
    const after = new Map(rows.map((r) => [r.n, r.paidPaise]));
    for (const x of allocations) {
      const r = rows.find((i) => i.n === x.n)!;
      const paid = kind === 'foreclosure' ? r.emiPaise : r.paidPaise + x.emiPaidPaise;
      after.set(x.n, paid);
      await tx
        .update(loanInstallments)
        .set({ paidPaise: paid, paidOn: paid >= r.emiPaise ? today : null })
        .where(and(eq(loanInstallments.loanId, loan.id), eq(loanInstallments.n, x.n)));
      await tx.insert(loanAllocations).values({ txnId: posted.txnId, loanId: loan.id, installmentN: x.n, principalPaise: x.principalPaise, interestPaise: x.interestPaise, lateFeePaise: x.lateFeePaise });
    }
    const outstanding = loan.principalOutstandingPaise - totals.principalPaise;
    const closed = rows.every((r) => after.get(r.n)! >= r.emiPaise);
    await tx
      .update(loans)
      .set({ principalOutstandingPaise: outstanding, ...(closed ? { status: kind === 'foreclosure' ? 'foreclosed' : 'closed', closedOn: today } : {}) })
      .where(eq(loans.id, loan.id));
    if (closed) await this.loans.releaseLiens(tx, loan.id);
    await this.audit.record(
      {
        action: kind === 'foreclosure' ? 'loan.foreclosed' : closed ? 'loan.closed' : 'loan.emi_received',
        module: 'loans',
        actor: { type: 'staff', id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleName },
        record: { type: 'loan', id: loan.loanNo },
        after: { txnNo: posted.txnNo, amountPaise, emis: ns, mode: input.mode },
        request: meta,
      },
      tx,
    );
    const sb = source ? posted.balances.get(source.id) : undefined;
    return {
      txnNo: posted.txnNo,
      receiptNo: posted.receiptNo!,
      postedAt: posted.postedAt.toISOString(),
      loanNo: loan.loanNo,
      amountPaise,
      mode: input.mode,
      reference: input.mode === 'cash' || input.mode === 'transfer' ? null : (input.reference ?? null),
      allocation: totals,
      instalments: allocations.map((x) => {
        const r = rows.find((i) => i.n === x.n)!;
        return { n: x.n, paidPaise: after.get(x.n)!, emiPaise: r.emiPaise, fullyPaid: after.get(x.n)! >= r.emiPaise };
      }),
      outstandingAfterPaise: outstanding,
      closed,
      member: { memberNo: member.memberNo, fullName: member.fullName },
      sourceAccount: sb ? { accountNo: sb.accountNo, balanceAfterPaise: sb.afterPaise } : null,
      postedBy: { staffNo: auth.staff.staffNo, fullName: auth.staff.fullName },
      branch: { name: auth.staff.branchName },
    };
  }

  // ── Foreclosure ─────────────────────────────────────────────────────────────────────────────
  private async quoteFor(loan: Loan, rows: InstalmentDue[]) {
    const today = this.clock.today();
    const fees = await this.lateFeePolicy();
    const dueNow = rows.filter((r) => r.paidPaise < r.emiPaise && r.dueDate <= today);
    const unpaidInterest = dueNow.reduce((s, r) => s + remainingOf(r).interestPaise, 0);
    const lateFee = dueNow.reduce((s, r) => s + lateFeeOwed(r, today, fees), 0);
    const lastDue = rows.filter((r) => r.dueDate <= today).at(-1)?.dueDate ?? loan.issuedOn!;
    const days = daysBetween(lastDue, today);
    const accrued = wholeRupees((loan.principalOutstandingPaise * loan.rateBp * days) / 10_000 / 12 / 30);
    return {
      loanNo: loan.loanNo,
      principalOutstandingPaise: loan.principalOutstandingPaise,
      unpaidInterestPaise: unpaidInterest,
      interestAccruedPaise: accrued,
      interestDays: days,
      lateFeePaise: lateFee,
      chargePaise: 0, // ⚖ A64: no foreclosure charge until the society says otherwise
      payoffPaise: loan.principalOutstandingPaise + unpaidInterest + accrued + lateFee,
    };
  }

  async foreclosureQuote(loanNo: string) {
    const { loan } = await this.running(loanNo);
    return this.quoteFor(loan, await this.instalments(loan.id));
  }

  async foreclose(loanNo: string, input: Omit<PayInput, 'amountPaise'>, auth: AuthContext, meta: PostingMeta) {
    assertMayHandle(input.mode, auth);
    const { loan, member } = await this.running(loanNo);
    const source = await this.payerAccount(input, member);
    const today = this.clock.today();
    const fees = await this.lateFeePolicy();
    return this.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(loans).where(eq(loans.id, loan.id)).for('update');
      if (locked.status !== 'active') throw this.notRunning(loan.loanNo);
      const rows = await this.instalments(loan.id, tx, true);
      const q = await this.quoteFor(locked, rows);
      // Due instalments in full (with their late fees); later ones: their principal only. This period's interest goes on the first of them.
      const due = rows.filter((r) => r.paidPaise < r.emiPaise && r.dueDate <= today);
      const later = rows.filter((r) => r.paidPaise < r.emiPaise && r.dueDate > today);
      const allocations: Allocation[] = allocatePayment(Number.MAX_SAFE_INTEGER, due, today, fees).allocations;
      for (const [i, r] of later.entries()) {
        const left = remainingOf(r);
        const interest = i === 0 ? q.interestAccruedPaise : 0;
        allocations.push({ n: r.n, lateFeePaise: 0, interestPaise: interest, principalPaise: left.principalPaise, emiPaidPaise: left.principalPaise + interest });
      }
      if (!later.length && q.interestAccruedPaise > 0) {
        const last = allocations.at(-1)!;
        last.interestPaise += q.interestAccruedPaise;
      }
      return this.applyPayment(tx, locked, member, rows, allocations, { ...input, amountPaise: q.payoffPaise }, source, auth, meta, 'foreclosure');
    });
  }

  // ── Reversal of an EMI (hook from the PostingService) ──────────────────────────────────────
  private async undoEmi(tx: DbOrTx, txn: typeof transactions.$inferSelect) {
    const [loan] = await tx.select().from(loans).where(eq(loans.id, txn.loanId!)).for('update');
    if (loan.status !== 'active') throw new AppError(HttpStatus.CONFLICT, 'REVERSAL_NOT_SUPPORTED', `${loan.loanNo} is closed: its EMIs can't be reversed here.`);
    const allocs = await tx.select().from(loanAllocations).where(eq(loanAllocations.txnId, txn.id));
    for (const a of allocs) {
      await tx
        .update(loanInstallments)
        .set({ paidPaise: sql`greatest(${loanInstallments.paidPaise} - ${a.principalPaise + a.interestPaise}, 0)`, paidOn: null })
        .where(and(eq(loanInstallments.loanId, loan.id), eq(loanInstallments.n, a.installmentN)));
    }
    await tx
      .update(loans)
      .set({ principalOutstandingPaise: loan.principalOutstandingPaise + allocs.reduce((s, a) => s + a.principalPaise, 0) })
      .where(eq(loans.id, loan.id));
  }

  // ── The loan's transactions and statement ───────────────────────────────────────────────────
  async transactions(loanNo: string) {
    const { loan } = await this.loans.loanWithMember(loanNo);
    const rows = await this.db.execute<{ txn_no: string; receipt_no: string | null; posted_at: Date; business_date: string; type: string; mode: string; amount: string; status: string; staff: string | null; principal: string | null; interest: string | null; late_fee: string | null; ns: number[] | null; change: string | null }>(sql`
      select t.txn_no, t.receipt_no, t.posted_at, t.business_date::text as business_date, t.type, t.mode, t.amount_paise as amount, t.status, s.full_name as staff,
             a.principal, a.interest, a.late_fee, a.ns, (select c.kind from loan_changes c where c.txn_id = t.id limit 1) as change
      from transactions t left join staff s on s.id = t.posted_by_staff_id
      left join (select txn_id, sum(principal_paise) as principal, sum(interest_paise) as interest, sum(late_fee_paise) as late_fee, array_agg(installment_n order by installment_n) as ns
                 from loan_allocations group by txn_id) a on a.txn_id = t.id
      where t.loan_id = ${loan.id} and t.type in ('disbursal', 'emi', 'part_payment')
      order by t.posted_at, length(t.txn_no), t.txn_no`);
    let balance = 0;
    const items = rows.rows.map((r) => {
      // A part-payment goes wholly to the principal; a top-up payout adds to it like the issue did.
      const principal = r.type === 'part_payment' ? Number(r.amount) : Number(r.principal ?? 0);
      if (r.status === 'completed') balance += r.type === 'disbursal' ? Number(r.amount) : -principal;
      return {
        txnNo: r.txn_no,
        receiptNo: r.receipt_no,
        postedAt: new Date(r.posted_at).toISOString(),
        businessDate: r.business_date,
        type: r.type,
        label: r.type === 'disbursal' ? (r.change === 'top_up' ? 'Top-up issued' : 'Loan issued') : r.type === 'part_payment' ? 'Part-payment' : emiLabel(r.ns ?? []),
        mode: r.mode,
        amountPaise: Number(r.amount),
        principalPaise: principal,
        interestPaise: Number(r.interest ?? 0),
        lateFeePaise: Number(r.late_fee ?? 0),
        balanceAfterPaise: balance,
        status: r.status,
        postedBy: r.staff,
      };
    });
    const emis = items.filter((i) => i.type === 'emi' && i.status === 'completed');
    if (loan.status === 'foreclosed' && emis.length) emis[emis.length - 1].label = 'Foreclosure';
    const received = items.filter((i) => (i.type === 'emi' || i.type === 'part_payment') && i.status === 'completed');
    const sum = (k: 'amountPaise' | 'principalPaise' | 'interestPaise' | 'lateFeePaise') => received.reduce((s, i) => s + i[k], 0);
    return { loanNo: loan.loanNo, items: items.reverse(), totals: { receivedPaise: sum('amountPaise'), principalPaise: sum('principalPaise'), interestPaise: sum('interestPaise'), lateFeePaise: sum('lateFeePaise') } };
  }

  async statementCsv(loanNo: string) {
    const t = await this.transactions(loanNo);
    const r = (p: number) => p / 100;
    return {
      filename: `statement-${t.loanNo}-${this.clock.today()}.csv`,
      csv: toCsv([
        ['Date', 'Txn ID', 'Receipt', 'Entry', 'Mode', 'Amount (₹)', 'Principal (₹)', 'Interest (₹)', 'Late fee (₹)', 'Balance after (₹)', 'Status'],
        ...[...t.items].reverse().map((i) => [i.businessDate, i.txnNo, i.receiptNo, i.label, i.mode, r(i.amountPaise), r(i.principalPaise), r(i.interestPaise), r(i.lateFeePaise), r(i.balanceAfterPaise), i.status]),
      ]),
    };
  }
}
