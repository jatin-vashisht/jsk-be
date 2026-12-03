import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { eq, inArray, sql } from 'drizzle-orm';
import { Clock } from '../../common/clock';
import { AppError, Errors } from '../../common/errors';
import { rupees } from '../../common/money';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { accounts, type AccountProduct } from '../accounts/accounts.schema';
import { AuditService } from '../audit/audit.service';
import { members } from '../members/members.schema';
import { journalEntries, journalLines, transactions, type TxnMode } from './cash.schema';
import { fiscalYear, journalLegs, receiptNo as formatReceipt } from './ledger-rules';

export type PostingActor = { staffId: string; branchId: string; name: string; role: string };
export type PostingMeta = { ip?: string | null; userAgent?: string | null; sessionId?: string | null };

export type PostRequest = {
  type: 'deposit' | 'withdrawal' | 'share' | 'fee';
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
};

export type Posted = {
  txnId: string;
  txnNo: string;
  receiptNo: string;
  businessDate: string;
  postedAt: Date;
  replayed: boolean;
  /** Balance of each member account the posting touched, before and after. */
  balances: Map<string, { accountNo: string; product: AccountProduct; beforePaise: number; afterPaise: number }>;
};

type LockedAccount = typeof accounts.$inferSelect;

/**
 * The single entry point for money (backend plan §6.1). In one database transaction it locks the
 * accounts, checks the rules, numbers the transaction and receipt, writes the transaction and its
 * balanced journal entry, moves the cached balances and audits it. Nothing else changes balances.
 */
@Injectable()
export class PostingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Posts inside `tx` when given (to group postings), otherwise in its own transaction. */
  async post(req: PostRequest, actor: PostingActor, meta: PostingMeta, tx?: DbOrTx): Promise<Posted> {
    return tx ? this.postIn(tx, req, actor, meta) : this.db.transaction((t) => this.postIn(t, req, actor, meta));
  }

  /** The next receipt number in a series for today's financial year (atomic counter). */
  async nextReceiptNo(tx: DbOrTx, series: 'RCPT' | 'PAY'): Promise<string> {
    const fy = fiscalYear(this.clock.today());
    const { rows } = await tx.execute<{ n: number }>(sql`
      insert into receipt_sequences (series, fiscal_year, next_value) values (${series}, ${fy}, 2)
      on conflict (series, fiscal_year) do update set next_value = receipt_sequences.next_value + 1
      returning next_value - 1 as n`);
    return formatReceipt(series, fy, Number(rows[0].n));
  }

  private async postIn(tx: DbOrTx, req: PostRequest, actor: PostingActor, meta: PostingMeta): Promise<Posted> {
    if (req.idempotencyKey) {
      const [done] = await tx.select().from(transactions).where(eq(transactions.idempotencyKey, req.idempotencyKey)).limit(1);
      if (done) return this.replay(tx, done);
    }

    // Lock every member account this posting touches, in a fixed order (no deadlocks).
    const ids = [req.accountId, req.sourceAccountId].filter((x): x is string => !!x).sort();
    const locked = new Map<string, LockedAccount>();
    if (ids.length) {
      const rows = await tx.select().from(accounts).where(inArray(accounts.id, ids)).orderBy(accounts.id).for('update');
      rows.forEach((r) => locked.set(r.id, r));
    }
    const account = req.accountId ? locked.get(req.accountId) : undefined;
    const source = req.sourceAccountId ? locked.get(req.sourceAccountId) : undefined;
    if ((req.accountId && !account) || (req.sourceAccountId && !source)) throw Errors.notFound('Account');

    const [member] = await tx.select({ status: members.status }).from(members).where(eq(members.id, req.memberId)).limit(1);
    if (!member) throw Errors.notFound('Member');
    if (member.status === 'deactivated' || member.status === 'rejected') throw new AppError(HttpStatus.CONFLICT, 'MEMBER_CLOSED', 'This membership is closed; no new entries can be posted.');
    for (const a of [account, source]) {
      if (a && a.status !== 'active') throw new AppError(HttpStatus.CONFLICT, 'ACCOUNT_CLOSED', `${a.accountNo} is closed.`);
      if (a && a.memberId !== req.memberId) throw new AppError(HttpStatus.BAD_REQUEST, 'WRONG_MEMBER', `${a.accountNo} belongs to another member.`);
    }
    // Money leaving an account: never more than is free (balance minus what is blocked as security).
    const leaving = req.type === 'withdrawal' ? account : source;
    if (leaving) {
      const available = leaving.balancePaise - leaving.blockedPaise;
      if (req.amountPaise > available) {
        const blocked = leaving.blockedPaise > 0 ? ` (${rupees(leaving.blockedPaise)} is blocked as security)` : '';
        throw new AppError(HttpStatus.CONFLICT, 'INSUFFICIENT_FUNDS', `Only ${rupees(available)} is available in ${leaving.accountNo}${blocked}.`, { availablePaise: available });
      }
    }

    const today = this.clock.today();
    const now = this.clock.now();
    const direction = req.type === 'withdrawal' ? 'out' : 'in';
    const { rows: seq } = await tx.execute<{ n: number }>(sql`select nextval('txn_no_seq') as n`);
    const txnNo = `TXN-${seq[0].n}`;
    const receipt = req.receiptNo ?? (await this.nextReceiptNo(tx, direction === 'in' ? 'RCPT' : 'PAY'));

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
        status: 'completed',
        postedByStaffId: actor.staffId,
        branchId: actor.branchId,
        idempotencyKey: req.idempotencyKey ?? null,
      })
      .returning();

    const legs = journalLegs({
      type: req.type,
      mode: req.mode,
      amountPaise: req.amountPaise,
      account: account ? { id: account.id, product: account.product } : null,
      sourceAccountId: source?.id ?? null,
    });
    const [entry] = await tx.insert(journalEntries).values({ txnId: txn.id, businessDate: today, narration: req.narration, postedAt: now }).returning({ id: journalEntries.id });
    await tx.insert(journalLines).values(legs.map((l) => ({ entryId: entry.id, glCode: l.gl, accountId: l.accountId ?? null, loanId: l.loanId ?? null, debitPaise: l.debitPaise, creditPaise: l.creditPaise })));

    // Member accounts are liabilities/equity: a credit raises the balance, a debit lowers it.
    const balances: Posted['balances'] = new Map();
    for (const l of legs) {
      if (!l.accountId) continue;
      const a = locked.get(l.accountId)!;
      const delta = l.creditPaise - l.debitPaise;
      await tx.update(accounts).set({ balancePaise: sql`${accounts.balancePaise} + ${delta}`, updatedAt: now }).where(eq(accounts.id, a.id));
      balances.set(a.id, { accountNo: a.accountNo, product: a.product, beforePaise: a.balancePaise, afterPaise: a.balancePaise + delta });
    }

    await this.audit.record(
      {
        action: 'txn.posted',
        module: 'cash',
        actor: { type: 'staff', id: actor.staffId, name: actor.name, role: actor.role },
        record: { type: 'transaction', id: txnNo },
        after: { type: req.type, mode: req.mode, amountPaise: req.amountPaise, receiptNo: receipt, accountNo: account?.accountNo ?? null, sourceAccountNo: source?.accountNo ?? null },
        request: meta,
      },
      tx,
    );
    return { txnId: txn.id, txnNo, receiptNo: receipt, businessDate: today, postedAt: now, replayed: false, balances };
  }

  /** The same idempotency key again: return what was posted the first time (balances as they are now). */
  private async replay(tx: DbOrTx, txn: typeof transactions.$inferSelect): Promise<Posted> {
    const balances: Posted['balances'] = new Map();
    if (txn.accountId) {
      const [a] = await tx.select().from(accounts).where(eq(accounts.id, txn.accountId));
      const delta = txn.direction === 'in' ? txn.amountPaise : -txn.amountPaise;
      balances.set(a.id, { accountNo: a.accountNo, product: a.product, beforePaise: a.balancePaise - delta, afterPaise: a.balancePaise });
    }
    return { txnId: txn.id, txnNo: txn.txnNo, receiptNo: txn.receiptNo!, businessDate: txn.businessDate, postedAt: txn.postedAt, replayed: true, balances };
  }
}
