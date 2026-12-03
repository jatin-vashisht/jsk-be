import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Errors } from '../../common/errors';
import { rupees } from '../../common/money';
import { DB, type Db } from '../../db/db.module';
import { ApprovalsService } from '../approvals/approvals.service';
import { transactions, type TxnMode } from './cash.schema';
import { notPending, ownEntry, reversalProblem, sameReceipt } from './correction-rules';
import { counterNarration } from './counter.service';
import { PostingService, type PostingMeta } from './posting.service';
import { buildReceipt, postingActor } from './receipt';
import { txnLabel } from './txn-labels';

type Group = { txnNo: string; receiptNo: string | null; total: number; count: number; memberName: string; label: string };

/**
 * Countersign of large withdrawals, declining them, and reversals (PRD §5.20, §5.24, §6.5). The
 * money side is the PostingService's; this checks who may do it, with which approval code.
 */
@Injectable()
export class CorrectionsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PostingService) private readonly posting: PostingService,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit() {
    this.approvals.register('txn.countersign', {
      permission: 'withdrawals.approve',
      describe: async (txnNo, auth) => {
        const t = await this.pending(txnNo, auth);
        return { recordId: t.txnNo, amountPaise: t.amountPaise, text: `Countersign withdrawal ${t.txnNo} of ${rupees(t.amountPaise)} from ${t.accountNo} (${t.memberName})` };
      },
    });
    this.approvals.register('txn.reverse', {
      permission: 'superadmin',
      describe: async (txnNo) => {
        const g = await this.reversalGroup(txnNo);
        const text =
          g.count > 1
            ? `Reverse receipt ${g.receiptNo}: ${g.count} entries, ${rupees(g.total)} for ${g.memberName}`
            : `Reverse ${g.txnNo} (${g.receiptNo}): ${g.label} of ${rupees(g.total)} for ${g.memberName}`;
        return { recordId: g.txnNo, amountPaise: g.total, text };
      },
    });
  }

  /** A withdrawal waiting for a countersign that `auth` may countersign (not their own). */
  private async pending(txnNo: string, auth: AuthContext) {
    const [t] = await this.db.execute<{ txn_no: string; status: string; mode: TxnMode; amount: string; posted_by: string | null; account_no: string | null; full_name: string | null }>(sql`
      select t.txn_no, t.status, t.mode, t.amount_paise as amount, t.posted_by_staff_id as posted_by, a.account_no, m.full_name
      from transactions t left join accounts a on a.id = t.account_id left join members m on m.id = t.member_id
      where t.txn_no = ${txnNo.toUpperCase()}`).then((r) => r.rows);
    if (!t) throw Errors.notFound('Transaction');
    if (t.status !== 'pending_countersign') throw notPending(t.txn_no);
    if (t.posted_by === auth.staff.id) throw ownEntry();
    return { txnNo: t.txn_no, mode: t.mode, amountPaise: Number(t.amount), accountNo: t.account_no, memberName: t.full_name };
  }

  /** The entry and every other entry on its receipt: reversed together. */
  private async reversalGroup(txnNo: string): Promise<Group> {
    const [t] = await this.db.select().from(transactions).where(eq(transactions.txnNo, txnNo.toUpperCase())).limit(1);
    if (!t) throw Errors.notFound('Transaction');
    const own = reversalProblem(t);
    if (own) throw own;
    const { rows } = await this.db.execute<{ txn_no: string; type: string; status: string; amount: string; product: string | null; full_name: string | null }>(sql`
      select t.txn_no, t.type, t.status, t.amount_paise as amount, a.product, m.full_name
      from transactions t left join accounts a on a.id = t.account_id left join members m on m.id = t.member_id
      where t.id = ${t.id} or (${sameReceipt(t)})
      order by length(t.txn_no), t.txn_no`);
    for (const r of rows) {
      const problem = reversalProblem({ txnNo: r.txn_no, type: r.type, status: r.status });
      if (problem) throw problem;
    }
    const mine = rows.find((r) => r.txn_no === t.txnNo)!;
    return {
      txnNo: t.txnNo,
      receiptNo: t.receiptNo,
      total: rows.reduce((s, r) => s + Number(r.amount), 0),
      count: rows.length,
      memberName: mine.full_name!,
      label: txnLabel({ type: mine.type, product: mine.product }),
    };
  }

  async countersign(txnNo: string, input: { challengeId: string; otp: string }, auth: AuthContext, meta: PostingMeta) {
    const t = await this.pending(txnNo, auth);
    await this.approvals.confirm(input.challengeId, input.otp, { action: 'txn.countersign', recordId: t.txnNo, amountPaise: t.amountPaise }, auth);
    const done = await this.posting.completePending(t.txnNo, counterNarration('withdrawal', t.mode, t.accountNo!), postingActor(auth), meta);
    return buildReceipt({
      posted: done.posted,
      kind: 'withdrawal',
      mode: done.txn.mode,
      amountPaise: done.txn.amountPaise,
      reference: done.txn.reference,
      remarks: done.txn.remarks,
      member: done.member,
      accountId: done.txn.accountId!,
      postedBy: done.postedBy,
      branchName: done.branchName,
      countersignedBy: { staffNo: auth.staff.staffNo, fullName: auth.staff.fullName },
      auth,
    });
  }

  async decline(txnNo: string, reason: string, auth: AuthContext, meta: PostingMeta) {
    const t = await this.posting.declinePending(txnNo.toUpperCase(), reason, postingActor(auth), meta);
    return { txnNo: t.txnNo, status: t.status, statusReason: t.statusReason };
  }

  async reverse(txnNo: string, input: { reason: string; challengeId: string; otp: string }, auth: AuthContext, meta: PostingMeta) {
    const g = await this.reversalGroup(txnNo);
    await this.approvals.confirm(input.challengeId, input.otp, { action: 'txn.reverse', recordId: g.txnNo, amountPaise: g.total }, auth);
    return this.posting.reverse(g.txnNo, input.reason, postingActor(auth), meta);
  }
}
