import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { Clock } from '../../common/clock';
import { AppError, Errors } from '../../common/errors';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { accounts, type AccountProduct } from '../accounts/accounts.schema';
import { AuditService } from '../audit/audit.service';
import { DayLock } from '../daybook/day-lock';
import { Notify } from '../notifications/notify';
import { LimitUsage } from '../limits/limit-usage';
import { members } from '../members/members.schema';
import { branches } from '../settings/settings.schema';
import { staff } from '../staff/staff.schema';
import { journalEntries, journalLines, transactions, type TxnMode, type TxnStatus } from './cash.schema';
import { insufficientFunds, notPending, reversalProblem } from './correction-rules';
import { fiscalYear, journalLegs, receiptNo as formatReceipt, type Leg } from './ledger-rules';

export type PostingActor = { staffId: string; branchId: string; name: string; role: string };
export type PostingMeta = { ip?: string | null; userAgent?: string | null; sessionId?: string | null };

export type PostRequest = {
  /** interest: a credit from the society (no receipt); closure_payout: a member's final settlement (DEC-24). */
  type: 'deposit' | 'withdrawal' | 'share' | 'fee' | 'interest' | 'closure_payout';
  mode: TxnMode;
  amountPaise: number;
  memberId: string;
  /** The member account the money goes into / comes out of (not used for fees). */
  accountId?: string | null;
  /** Transfers: the member's savings account the money comes from. */
  sourceAccountId?: string | null;
  reference?: string | null;
  remarks?: string | null;
  narration: string;
  idempotencyKey?: string | null;
  /** Put several postings on one receipt (registration fees). Otherwise the next RCPT/PAY number. */
  receiptNo?: string | null;
  /** Large withdrawal: record it as waiting for a countersign. No money moves; the amount is held. */
  hold?: boolean;
};

type Balances = Map<string, { accountNo: string; product: AccountProduct; beforePaise: number; afterPaise: number }>;

export type Posted = {
  txnId: string;
  txnNo: string;
  /** null while a withdrawal waits for its countersign (the PAY number comes with it). */
  receiptNo: string | null;
  status: TxnStatus;
  businessDate: string;
  postedAt: Date;
  replayed: boolean;
  /** Balance of each member account the posting touched, before and after. */
  balances: Balances;
};

type LockedAccount = typeof accounts.$inferSelect;
/** What another module must undo when one of its entries is reversed (EMIs: the instalments and the loan). */
export type ReversalHook = (tx: DbOrTx, original: typeof transactions.$inferSelect) => Promise<void>;

/** A loan posting (disbursal or top-up payout, EMI, part-payment) with its journal lines worked out by the Loans module. */
export type LoanPostRequest = {
  type: 'disbursal' | 'emi' | 'part_payment';
  mode: TxnMode;
  amountPaise: number;
  memberId: string;
  loanId: string;
  /** The member account shown on the transaction (savings credited at issue, or paying the EMI). */
  accountId?: string | null;
  legs: Leg[];
  narration: string;
  reference?: string | null;
  remarks?: string | null;
  idempotencyKey?: string | null;
};
type Txn = typeof transactions.$inferSelect;

const closedMember = () => new AppError(HttpStatus.CONFLICT, 'MEMBER_CLOSED', 'This membership is closed; no new entries can be posted.');
const closedAccount = (a: LockedAccount) => new AppError(HttpStatus.CONFLICT, 'ACCOUNT_CLOSED', `${a.accountNo} is closed.`);

/**
 * The single entry point for money (backend plan §6.1). In one database transaction it locks the
 * accounts, checks the rules, numbers the transaction and receipt, writes the transaction and its
 * balanced journal entry, moves the cached balances and audits it. Nothing else changes balances.
 * Countersigns and reversals (module 8) go through here too.
 */
@Injectable()
export class PostingService {
  private readonly reversalHooks = new Map<string, ReversalHook>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LimitUsage) private readonly limits: LimitUsage,
    @Inject(DayLock) private readonly dayLock: DayLock,
    @Inject(Notify) private readonly notify: Notify,
  ) {}

  /** The Loans module registers what to undo when an EMI is reversed. */
  onReverse(type: string, hook: ReversalHook) {
    this.reversalHooks.set(type, hook);
  }

  /** Posts inside `tx` when given (to group postings), otherwise in its own transaction. */
  async post(req: PostRequest, actor: PostingActor, meta: PostingMeta, tx?: DbOrTx): Promise<Posted> {
    return tx ? this.postIn(tx, req, actor, meta) : this.db.transaction((t) => this.postIn(t, req, actor, meta));
  }

  /** The next receipt number in a series for today's financial year (atomic counter). */
  async nextReceiptNo(tx: DbOrTx, series: 'RCPT' | 'PAY' | 'REV' | 'DSB'): Promise<string> {
    const fy = fiscalYear(this.clock.today());
    const { rows } = await tx.execute<{ n: number }>(sql`
      insert into receipt_sequences (series, fiscal_year, next_value) values (${series}, ${fy}, 2)
      on conflict (series, fiscal_year) do update set next_value = receipt_sequences.next_value + 1
      returning next_value - 1 as n`);
    return formatReceipt(series, fy, Number(rows[0].n));
  }

  private async nextTxnNo(tx: DbOrTx) {
    const { rows } = await tx.execute<{ n: number }>(sql`select nextval('txn_no_seq') as n`);
    return `TXN-${rows[0].n}`;
  }

  /** Withdrawals waiting for a countersign on this account (held: they can't be paid out twice). */
  private async held(tx: DbOrTx, accountId: string, exceptTxnId?: string) {
    const [r] = await tx
      .select({ paise: sql<string>`coalesce(sum(${transactions.amountPaise}), 0)` })
      .from(transactions)
      .where(and(eq(transactions.accountId, accountId), eq(transactions.status, 'pending_countersign'), exceptTxnId ? ne(transactions.id, exceptTxnId) : undefined));
    return Number(r.paise);
  }

  /** Money leaving an account: never more than is free (balance − blocked as security − held for a countersign). */
  private async assertAvailable(tx: DbOrTx, a: LockedAccount, amountPaise: number, exceptTxnId?: string) {
    const held = await this.held(tx, a.id, exceptTxnId);
    if (amountPaise > a.balancePaise - a.blockedPaise - held) throw insufficientFunds(a, held);
  }

  private async lockAccounts(tx: DbOrTx, ids: string[]) {
    const locked = new Map<string, LockedAccount>();
    const unique = [...new Set(ids)].sort();
    if (unique.length) {
      const rows = await tx.select().from(accounts).where(inArray(accounts.id, unique)).orderBy(accounts.id).for('update');
      rows.forEach((r) => locked.set(r.id, r));
    }
    return locked;
  }

  /** Member accounts are liabilities/equity: a credit raises the balance, a debit lowers it. */
  private async applyLegs(tx: DbOrTx, legs: { accountId?: string | null; debitPaise: number; creditPaise: number }[], locked: Map<string, LockedAccount>, now: Date) {
    const delta = new Map<string, number>();
    for (const l of legs) if (l.accountId) delta.set(l.accountId, (delta.get(l.accountId) ?? 0) + l.creditPaise - l.debitPaise);
    const balances: Balances = new Map();
    for (const [id, d] of delta) {
      const a = locked.get(id)!;
      await tx.update(accounts).set({ balancePaise: sql`${accounts.balancePaise} + ${d}`, updatedAt: now }).where(eq(accounts.id, id));
      balances.set(id, { accountNo: a.accountNo, product: a.product, beforePaise: a.balancePaise, afterPaise: a.balancePaise + d });
    }
    return balances;
  }

  private async writeEntry(tx: DbOrTx, txnId: string, businessDate: string, narration: string, now: Date, legs: { gl: string; accountId?: string | null; loanId?: string | null; debitPaise: number; creditPaise: number }[]) {
    const [entry] = await tx.insert(journalEntries).values({ txnId, businessDate, narration, postedAt: now }).returning({ id: journalEntries.id });
    await tx.insert(journalLines).values(legs.map((l) => ({ entryId: entry.id, glCode: l.gl, accountId: l.accountId ?? null, loanId: l.loanId ?? null, debitPaise: l.debitPaise, creditPaise: l.creditPaise })));
  }

  private actorRef(actor: PostingActor) {
    return { type: 'staff' as const, id: actor.staffId, name: actor.name, role: actor.role };
  }

  private async postIn(tx: DbOrTx, req: PostRequest, actor: PostingActor, meta: PostingMeta): Promise<Posted> {
    if (req.idempotencyKey) {
      const [done] = await tx.select().from(transactions).where(eq(transactions.idempotencyKey, req.idempotencyKey)).limit(1);
      if (done) return this.replay(tx, done);
    }

    // A closed day takes no more entries (day book approved). Then lock every member account this
    // posting touches, in a fixed order (no deadlocks).
    await this.dayLock.assertOpen(tx, this.clock.today());
    const locked = await this.lockAccounts(tx, [req.accountId, req.sourceAccountId].filter((x): x is string => !!x));
    const account = req.accountId ? locked.get(req.accountId) : undefined;
    const source = req.sourceAccountId ? locked.get(req.sourceAccountId) : undefined;
    if ((req.accountId && !account) || (req.sourceAccountId && !source)) throw Errors.notFound('Account');

    const [member] = await tx.select({ status: members.status, fullName: members.fullName }).from(members).where(eq(members.id, req.memberId)).limit(1);
    if (!member) throw Errors.notFound('Member');
    if (member.status === 'deactivated' || member.status === 'rejected') throw closedMember();
    for (const a of [account, source]) {
      if (a && a.status !== 'active') throw closedAccount(a);
      if (a && a.memberId !== req.memberId) throw new AppError(HttpStatus.BAD_REQUEST, 'WRONG_MEMBER', `${a.accountNo} belongs to another member.`);
    }
    const out = req.type === 'withdrawal' || req.type === 'closure_payout';
    const leaving = out ? account : source;
    if (leaving) await this.assertAvailable(tx, leaving, req.amountPaise);

    const today = this.clock.today();
    const now = this.clock.now();
    const direction = out ? 'out' : 'in';
    const held = req.type === 'withdrawal' && !!req.hold;
    // Cash uses the daily work limit when the money moves (a held withdrawal: when countersigned).
    if (!held) await this.limits.consume(tx, { staffId: actor.staffId, type: req.type, mode: req.mode, amountPaise: req.amountPaise, businessDate: today });
    const txnNo = await this.nextTxnNo(tx);
    // Interest credits carry no receipt (nobody hands money over); everything else gets the next RCPT / PAY number.
    const receipt = held || req.type === 'interest' ? null : (req.receiptNo ?? (await this.nextReceiptNo(tx, direction === 'in' ? 'RCPT' : 'PAY')));

    const [txn] = await tx
      .insert(transactions)
      .values({
        txnNo,
        receiptNo: receipt,
        businessDate: today,
        postedAt: now,
        type: req.type,
        mode: req.mode,
        amountPaise: req.amountPaise,
        direction,
        memberId: req.memberId,
        accountId: req.accountId ?? null,
        reference: req.reference || null,
        remarks: req.remarks || null,
        status: held ? 'pending_countersign' : 'completed',
        postedByStaffId: actor.staffId,
        branchId: actor.branchId,
        idempotencyKey: req.idempotencyKey ?? null,
      })
      .returning();

    let balances: Balances = new Map();
    if (held) {
      balances.set(account!.id, { accountNo: account!.accountNo, product: account!.product, beforePaise: account!.balancePaise, afterPaise: account!.balancePaise });
    } else {
      const legs = journalLegs({
        type: req.type,
        mode: req.mode,
        amountPaise: req.amountPaise,
        account: account ? { id: account.id, product: account.product } : null,
        sourceAccountId: source?.id ?? null,
      });
      await this.writeEntry(tx, txn.id, today, req.narration, now, legs);
      balances = await this.applyLegs(tx, legs, locked, now);
    }

    await this.audit.record(
      {
        action: held ? 'txn.countersign_requested' : 'txn.posted',
        module: 'cash',
        actor: this.actorRef(actor),
        record: { type: 'transaction', id: txnNo },
        after: { type: req.type, mode: req.mode, amountPaise: req.amountPaise, receiptNo: receipt, accountNo: account?.accountNo ?? null, sourceAccountNo: source?.accountNo ?? null },
        request: meta,
      },
      tx,
    );
    // N10: a large withdrawal waits for a countersign; tell the people who can give it.
    if (held) {
      await this.notify.emit(tx, { type: 'withdrawal.held', txnNo, accountNo: account!.accountNo, memberName: member.fullName, amountPaise: req.amountPaise, posterId: actor.staffId, posterName: actor.name });
    }
    return { txnId: txn.id, txnNo, receiptNo: receipt, status: txn.status, businessDate: today, postedAt: now, replayed: false, balances };
  }

  /**
   * Loan money (module 10), inside the caller's transaction (the loan and its schedule change with
   * it): the same locks, member and account checks, daily limit, numbering (DSB vouchers for
   * disbursals), balanced journal, balances and audit as every other posting.
   */
  async postLoan(tx: DbOrTx, req: LoanPostRequest, actor: PostingActor, meta: PostingMeta): Promise<Posted> {
    if (req.idempotencyKey) {
      const [done] = await tx.select().from(transactions).where(eq(transactions.idempotencyKey, req.idempotencyKey)).limit(1);
      if (done) return this.replay(tx, done);
    }
    await this.dayLock.assertOpen(tx, this.clock.today());
    const locked = await this.lockAccounts(tx, req.legs.map((l) => l.accountId).filter((x): x is string => !!x));
    const [member] = await tx.select({ status: members.status }).from(members).where(eq(members.id, req.memberId)).limit(1);
    if (member.status === 'deactivated' || member.status === 'rejected') throw closedMember();
    const net = new Map<string, number>();
    for (const l of req.legs) if (l.accountId) net.set(l.accountId, (net.get(l.accountId) ?? 0) + l.creditPaise - l.debitPaise);
    for (const [id, d] of net) {
      const a = locked.get(id)!;
      if (a.status !== 'active') throw closedAccount(a);
      if (d < 0) await this.assertAvailable(tx, a, -d);
    }
    const today = this.clock.today();
    const now = this.clock.now();
    await this.limits.consume(tx, { staffId: actor.staffId, type: req.type, mode: req.mode, amountPaise: req.amountPaise, businessDate: today });
    const txnNo = await this.nextTxnNo(tx);
    const receipt = await this.nextReceiptNo(tx, req.type === 'disbursal' ? 'DSB' : 'RCPT');
    const [txn] = await tx
      .insert(transactions)
      .values({
        txnNo,
        receiptNo: receipt,
        businessDate: today,
        postedAt: now,
        type: req.type,
        mode: req.mode,
        amountPaise: req.amountPaise,
        direction: req.type === 'disbursal' ? 'out' : 'in',
        memberId: req.memberId,
        accountId: req.accountId ?? null,
        loanId: req.loanId,
        reference: req.reference || null,
        remarks: req.remarks || null,
        status: 'completed',
        postedByStaffId: actor.staffId,
        branchId: actor.branchId,
        idempotencyKey: req.idempotencyKey ?? null,
      })
      .returning();
    await this.writeEntry(tx, txn.id, today, req.narration, now, req.legs);
    const balances = await this.applyLegs(tx, req.legs, locked, now);
    await this.audit.record(
      {
        action: 'txn.posted',
        module: 'cash',
        actor: this.actorRef(actor),
        record: { type: 'transaction', id: txnNo },
        after: { type: req.type, mode: req.mode, amountPaise: req.amountPaise, receiptNo: receipt, loanId: req.loanId },
        request: meta,
      },
      tx,
    );
    return { txnId: txn.id, txnNo, receiptNo: receipt, status: 'completed', businessDate: today, postedAt: now, replayed: false, balances };
  }

  /** The same idempotency key again: return what was posted the first time (balances as they are now). */
  private async replay(tx: DbOrTx, txn: Txn): Promise<Posted> {
    const balances: Balances = new Map();
    if (txn.accountId) {
      const [a] = await tx.select().from(accounts).where(eq(accounts.id, txn.accountId));
      const delta = txn.status !== 'completed' ? 0 : txn.direction === 'in' ? txn.amountPaise : -txn.amountPaise;
      balances.set(a.id, { accountNo: a.accountNo, product: a.product, beforePaise: a.balancePaise - delta, afterPaise: a.balancePaise });
    }
    return { txnId: txn.id, txnNo: txn.txnNo, receiptNo: txn.receiptNo, status: txn.status, businessDate: txn.businessDate, postedAt: txn.postedAt, replayed: true, balances };
  }

  /** Locks a withdrawal that waits for a countersign. */
  private async lockPending(tx: DbOrTx, txnNo: string) {
    const [t] = await tx.select().from(transactions).where(eq(transactions.txnNo, txnNo)).for('update');
    if (!t) throw Errors.notFound('Transaction');
    if (t.status !== 'pending_countersign') throw notPending(t.txnNo);
    return t;
  }

  /**
   * Countersign: the held withdrawal now moves the money — rules checked again (the money must still
   * be there), PAY voucher, journal, balance. Dated the day it is countersigned.
   */
  async completePending(txnNo: string, narration: string, actor: PostingActor, meta: PostingMeta) {
    return this.db.transaction(async (tx) => {
      await this.dayLock.assertOpen(tx, this.clock.today());
      const t = await this.lockPending(tx, txnNo);
      const locked = await this.lockAccounts(tx, [t.accountId!]);
      const account = locked.get(t.accountId!)!;
      const [member] = await tx.select({ status: members.status, memberNo: members.memberNo, fullName: members.fullName }).from(members).where(eq(members.id, t.memberId!));
      if (member.status === 'deactivated' || member.status === 'rejected') throw closedMember();
      if (account.status !== 'active') throw closedAccount(account);
      await this.assertAvailable(tx, account, t.amountPaise, t.id);

      const today = this.clock.today();
      const now = this.clock.now();
      // The entry is the cashier's: it uses their limit, today.
      await this.limits.consume(tx, { staffId: t.postedByStaffId!, type: 'withdrawal', mode: t.mode, amountPaise: t.amountPaise, businessDate: today });
      const receipt = await this.nextReceiptNo(tx, 'PAY');
      const legs = journalLegs({ type: 'withdrawal', mode: t.mode, amountPaise: t.amountPaise, account: { id: account.id, product: account.product } });
      await this.writeEntry(tx, t.id, today, narration, now, legs);
      const balances = await this.applyLegs(tx, legs, locked, now);
      const [done] = await tx
        .update(transactions)
        .set({ status: 'completed', receiptNo: receipt, businessDate: today, countersignedByStaffId: actor.staffId, countersignedAt: now })
        .where(eq(transactions.id, t.id))
        .returning();
      const [poster] = await tx.select({ staffNo: staff.staffNo, fullName: staff.fullName }).from(staff).where(eq(staff.id, t.postedByStaffId!));
      const [branch] = await tx.select({ name: branches.name }).from(branches).where(eq(branches.id, t.branchId));
      await this.audit.record(
        {
          action: 'txn.countersigned',
          module: 'cash',
          actor: this.actorRef(actor),
          record: { type: 'transaction', id: t.txnNo },
          otpVerified: true,
          after: { amountPaise: t.amountPaise, receiptNo: receipt, accountNo: account.accountNo },
          request: meta,
        },
        tx,
      );
      const posted: Posted = { txnId: t.id, txnNo: t.txnNo, receiptNo: receipt, status: 'completed', businessDate: today, postedAt: t.postedAt, replayed: false, balances };
      return { posted, txn: done, member: { memberNo: member.memberNo, fullName: member.fullName }, postedBy: poster, branchName: branch.name };
    });
  }

  /** Decline a held withdrawal: nothing moves, the hold is released. */
  async declinePending(txnNo: string, reason: string, actor: PostingActor, meta: PostingMeta) {
    return this.db.transaction(async (tx) => {
      const t = await this.lockPending(tx, txnNo);
      const [done] = await tx.update(transactions).set({ status: 'failed', statusReason: `Declined: ${reason}` }).where(eq(transactions.id, t.id)).returning();
      await this.audit.record(
        { action: 'txn.countersign_declined', module: 'cash', actor: this.actorRef(actor), record: { type: 'transaction', id: t.txnNo }, reason, after: { amountPaise: t.amountPaise }, request: meta },
        tx,
      );
      return done;
    });
  }

  /**
   * Reversal (backend plan §6.1): a new `reversal` transaction per entry with the mirror image of its
   * journal lines, linked to the original, which is marked reversed. Every entry on the same receipt
   * is reversed together (a receipt is one document). Nothing is updated or deleted in the ledger.
   */
  async reverse(txnNo: string, reason: string, actor: PostingActor, meta: PostingMeta) {
    return this.db.transaction(async (tx) => {
      await this.dayLock.assertOpen(tx, this.clock.today()); // the reversal is posted today
      const [target] = await tx.select().from(transactions).where(eq(transactions.txnNo, txnNo)).for('update');
      if (!target) throw Errors.notFound('Transaction');
      const problem = reversalProblem(target);
      if (problem) throw problem;
      const group = await tx
        .select()
        .from(transactions)
        .where(
          sql`${transactions.id} = ${target.id} or (${transactions.receiptNo} = ${target.receiptNo} and ${transactions.memberId} = ${target.memberId} and ${transactions.businessDate} = ${target.businessDate} and ${transactions.status} = 'completed')`,
        )
        .orderBy(sql`length(${transactions.txnNo})`, transactions.txnNo)
        .for('update');
      for (const g of group) {
        const p = reversalProblem(g);
        if (p) throw p;
      }

      const entries = await tx.select().from(journalEntries).where(inArray(journalEntries.txnId, group.map((g) => g.id)));
      const lines = await tx.select().from(journalLines).where(inArray(journalLines.entryId, entries.map((e) => e.id)));
      const locked = await this.lockAccounts(tx, lines.map((l) => l.accountId).filter((x): x is string => !!x));
      // Mirror lines move each account by (debit − credit) of the original; money leaving must be free.
      const net = new Map<string, number>();
      for (const l of lines) if (l.accountId) net.set(l.accountId, (net.get(l.accountId) ?? 0) + l.debitPaise - l.creditPaise);
      for (const [id, d] of net) {
        const a = locked.get(id)!;
        if (a.status !== 'active') throw closedAccount(a);
        if (d < 0) await this.assertAvailable(tx, a, -d);
      }

      const today = this.clock.today();
      const now = this.clock.now();
      const revNo = await this.nextReceiptNo(tx, 'REV');
      const reversed: { txnNo: string; reversalTxnNo: string; amountPaise: number; accountNo: string | null }[] = [];
      const mirrored: { accountId?: string | null; debitPaise: number; creditPaise: number }[] = [];
      for (const g of group) {
        const no = await this.nextTxnNo(tx);
        const [rev] = await tx
          .insert(transactions)
          .values({
            txnNo: no,
            receiptNo: revNo,
            businessDate: today,
            postedAt: now,
            type: 'reversal',
            mode: g.mode,
            amountPaise: g.amountPaise,
            direction: g.direction === 'in' ? 'out' : 'in',
            memberId: g.memberId,
            accountId: g.accountId,
            loanId: g.loanId,
            reference: g.reference,
            remarks: reason,
            status: 'completed',
            postedByStaffId: actor.staffId,
            branchId: actor.branchId,
            reversalOfTxnId: g.id,
          })
          .returning();
        const entry = entries.find((e) => e.txnId === g.id)!;
        const mirror = lines.filter((l) => l.entryId === entry.id).map((l) => ({ gl: l.glCode, accountId: l.accountId, loanId: l.loanId, debitPaise: l.creditPaise, creditPaise: l.debitPaise }));
        await this.writeEntry(tx, rev.id, today, `Reversal of ${g.txnNo} · ${reason}`, now, mirror);
        mirrored.push(...mirror);
        await tx.update(transactions).set({ status: 'reversed', statusReason: reason }).where(eq(transactions.id, g.id));
        await this.reversalHooks.get(g.type)?.(tx, g);
        // Cash that didn't really happen gives that day's limit back to whoever entered it.
        // (Reversible entries are deposits, withdrawals, fees and shares: always entered by a staff member.)
        await this.limits.release(tx, { staffId: g.postedByStaffId!, type: g.type, mode: g.mode, amountPaise: g.amountPaise, businessDate: g.businessDate });
        reversed.push({ txnNo: g.txnNo, reversalTxnNo: no, amountPaise: g.amountPaise, accountNo: g.accountId ? locked.get(g.accountId)!.accountNo : null });
      }
      const balances = await this.applyLegs(tx, mirrored, locked, now);
      // A reversed registration-fees receipt: the fees are due again.
      await tx.update(members).set({ feesReceiptNo: null, updatedAt: now }).where(sql`${members.feesReceiptNo} = ${target.receiptNo}`);

      await this.audit.record(
        {
          action: 'txn.reversed',
          module: 'cash',
          actor: this.actorRef(actor),
          record: { type: 'transaction', id: target.txnNo },
          otpVerified: true,
          reason,
          after: { receiptNo: target.receiptNo, reversalReceiptNo: revNo, reversed },
          request: meta,
        },
        tx,
      );
      return {
        reversalReceiptNo: revNo,
        reason,
        reversed,
        accounts: [...balances.values()].map((b) => ({ accountNo: b.accountNo, balanceAfterPaise: b.afterPaise })).sort((a, b) => a.accountNo.localeCompare(b.accountNo)),
      };
    });
  }
}
