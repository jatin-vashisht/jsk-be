import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, max } from 'drizzle-orm';
import { Clock } from '../../common/clock';
import { AppError, Errors, FieldErrors } from '../../common/errors';
import { rupees } from '../../common/money';
import { DB, type Db } from '../../db/db.module';
import { accountFdTerms, accounts } from '../accounts/accounts.schema';
import { ApprovalsService } from '../approvals/approvals.service';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../../common/auth/auth-context';
import { journalEntries, journalLines, transactions } from '../cash/cash.schema';
import { PostingService, type PostingMeta } from '../cash/posting.service';
import { assertMayHandle, postingActor } from '../cash/receipt';
import { FilesService } from '../files/files.service';
import { SocietyPolicy } from '../settings/society-policy';
import { accruedInterestPaise, closureLine, fdPrematureInterestPaise } from './closure-rules';
import type { DeactivateMemberInput } from './member-closure.dto';
import { members } from './members.schema';
import { MembersService } from './members.service';

const later = (a: string, b: string) => (a > b ? a : b);
const blocked = (checks: { checks: { ok: boolean; title: string }[] }) =>
  new AppError(HttpStatus.CONFLICT, 'DEACTIVATION_BLOCKED', `Clear these first: ${checks.checks.filter((c) => !c.ok).map((c) => c.title.toLowerCase()).join('; ')}.`, { checks });
const closedMember = () => new AppError(HttpStatus.CONFLICT, 'MEMBER_CLOSED', 'This membership is already closed.');

/**
 * Deactivating a member (PRD §6.3, DEC-24): the checks, the final settlement (balance + closing interest of every
 * open account), the payout by bank transfer or cash (s.269T cap), every account closed and the membership closed.
 * The super admin approves with a code for exactly this amount; all money goes through PostingService.
 */
@Injectable()
export class MemberClosureService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(MembersService) private readonly membersService: MembersService,
    @Inject(PostingService) private readonly posting: PostingService,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {
    this.approvals.register('member.deactivate', {
      permission: 'superadmin',
      describe: async (memberNo) => {
        const q = await this.quote(memberNo);
        if (!q.checks.allClear) throw blocked(q.checks);
        return { recordId: q.memberNo, amountPaise: q.totals.netPaise, text: `Deactivate ${q.fullName} (A/c ${q.memberNo}) and pay out ${rupees(q.totals.netPaise)}` };
      },
    });
  }

  private async member(memberNo: string) {
    const [m] = await this.db.select().from(members).where(eq(members.memberNo, memberNo.toUpperCase())).limit(1);
    if (!m) throw Errors.notFound('Member');
    if (m.status === 'deactivated' || m.status === 'rejected') throw closedMember();
    return m;
  }

  /** Closing interest for one account up to today (assumptions A94–A97). */
  private async interestFor(a: typeof accounts.$inferSelect, today: string): Promise<number> {
    if (a.product === 'SHARE' || a.balancePaise <= 0) return 0;
    if (a.product === 'FD') {
      const [terms] = await this.db.select({ maturityDate: accountFdTerms.maturityDate }).from(accountFdTerms).where(eq(accountFdTerms.accountId, a.id)).limit(1);
      const matured = terms && terms.maturityDate <= today;
      return fdPrematureInterestPaise({ principalPaise: a.balancePaise, rateBp: a.rateBp, from: a.openedOn, to: matured ? terms.maturityDate : today, penaltyBp: matured ? 0 : 100 });
    }
    const [last] = await this.db
      .select({ on: max(transactions.businessDate) })
      .from(transactions)
      .where(and(eq(transactions.accountId, a.id), eq(transactions.type, 'interest'), eq(transactions.status, 'completed')));
    const from = later(a.openedOn, last?.on ?? a.openedOn);
    // Every movement of this account after `from`, from the journal (transfers out of it too).
    const moves = await this.db
      .select({ date: journalEntries.businessDate, d: journalLines.debitPaise, c: journalLines.creditPaise })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(and(eq(journalLines.accountId, a.id), gt(journalEntries.businessDate, from)));
    return accruedInterestPaise({ rateBp: a.rateBp, from, to: today, closingPaise: a.balancePaise, movements: moves.map((x) => ({ date: x.date, signedPaise: x.c - x.d })) });
  }

  /** What deactivating would do today: the checks, each account's payout and the total. */
  async quote(memberNo: string) {
    const m = await this.member(memberNo);
    const today = this.clock.today();
    const [checks, open, cashCapPaise] = await Promise.all([
      this.membersService.deactivationChecks(m.memberNo),
      this.db.select().from(accounts).where(and(eq(accounts.memberId, m.id), eq(accounts.status, 'active'))).orderBy(accounts.accountNo),
      this.policy.cashPayoutCapPaise(),
    ]);
    const priced = await Promise.all(open.map(async (a) => ({ id: a.id, ...closureLine({ accountNo: a.accountNo, product: a.product, balancePaise: a.balancePaise, interestPaise: await this.interestFor(a, today) }) })));
    const order = ['SB', 'CD', 'RD', 'FD', 'SHARE'];
    priced.sort((x, y) => order.indexOf(x.product) - order.indexOf(y.product) || x.accountNo.localeCompare(y.accountNo));
    const totals = {
      balancesPaise: priced.reduce((s, l) => s + l.balancePaise, 0),
      interestPaise: priced.reduce((s, l) => s + l.interestPaise, 0),
      netPaise: priced.reduce((s, l) => s + l.payoutPaise, 0),
    };
    return { member: m, memberNo: m.memberNo, fullName: m.fullName, today, checks, priced, lines: priced.map(({ id: _, ...l }) => l), totals, cashCapPaise, cashAllowed: totals.netPaise <= cashCapPaise };
  }

  async deactivate(memberNo: string, input: DeactivateMemberInput, auth: AuthContext, meta: PostingMeta) {
    const q = await this.quote(memberNo);
    const today = q.today;
    if (input.requestedOn > today) throw new FieldErrors({ requestedOn: "Can't be a future date" });
    if (input.payoutMode === 'cash' && !q.cashAllowed) throw new FieldErrors({ payoutMode: `Payouts over ${rupees(q.cashCapPaise)} must go by bank transfer (Income Tax Act s.269T)` });
    assertMayHandle(input.payoutMode, auth);
    if (!q.checks.allClear) throw blocked(q.checks);
    await this.approvals.confirm(input.challengeId, input.otp, { action: 'member.deactivate', recordId: q.memberNo, amountPaise: q.totals.netPaise }, auth);

    return this.db.transaction(async (tx) => {
      const [m] = await tx.select().from(members).where(eq(members.id, q.member.id)).for('update');
      if (m.status === 'deactivated' || m.status === 'rejected') throw closedMember();
      const actor = postingActor(auth);
      let receiptNo: string | null = null;
      for (const l of q.priced) {
        if (l.interestPaise > 0) {
          await this.posting.post({ type: 'interest', mode: 'system', amountPaise: l.interestPaise, memberId: m.id, accountId: l.id, narration: `Closing interest · ${l.accountNo}` }, actor, meta, tx);
        }
        if (l.payoutPaise > 0) {
          receiptNo ??= await this.posting.nextReceiptNo(tx, 'PAY');
          await this.posting.post(
            { type: 'closure_payout', mode: input.payoutMode, amountPaise: l.payoutPaise, memberId: m.id, accountId: l.id, reference: input.reference || null, receiptNo, narration: `Final settlement · ${l.accountNo} · ${m.memberNo}` },
            actor,
            meta,
            tx,
          );
        }
      }
      const now = this.clock.now();
      if (q.priced.length) await tx.update(accounts).set({ status: 'closed', closedOn: today, updatedAt: now }).where(inArray(accounts.id, q.priced.map((l) => l.id)));
      await tx
        .update(members)
        .set({
          status: 'deactivated',
          deactivatedOn: today,
          deactivationReason: input.reason,
          deactivationNotes: input.notes || null,
          deactivationRequestedOn: input.requestedOn,
          deactivatedByStaffId: auth.staff.id,
          closurePayoutMode: input.payoutMode,
          closureReference: input.reference || null,
          updatedAt: now,
        })
        .where(eq(members.id, m.id));
      await this.files.link(tx, { member_closure_request: input.closureRequestFileId }, { type: 'member', id: m.id, no: m.memberNo }, auth);
      await this.audit.record(
        {
          action: 'member.deactivated',
          module: 'members',
          actor: { type: 'staff', id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleCode },
          record: { type: 'member', id: m.memberNo },
          before: { status: m.status },
          after: { status: 'deactivated', reason: input.reason, payoutMode: input.payoutMode, receiptNo, ...q.totals, accounts: q.lines.map((l) => l.accountNo) },
          otpVerified: true,
          request: meta,
        },
        tx,
      );
      return { memberNo: m.memberNo, status: 'deactivated' as const, deactivatedOn: today, payoutMode: input.payoutMode, reference: input.reference || null, receiptNo, lines: q.lines, totals: q.totals };
    });
  }
}
