import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, count, eq, gt, sql } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { addMonths } from '../../common/dates';
import { AppError, Errors, FieldErrors } from '../../common/errors';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { journalLines, transactions } from '../cash/cash.schema';
import { PostingService, type PostingMeta } from '../cash/posting.service';
import { assertMayHandle, buildReceipt, postingActor } from '../cash/receipt';
import { members } from '../members/members.schema';
import { branches, depositSchemes } from '../settings/settings.schema';
import type { OpenAccountInput } from './accounts.dto';
import { accountFdTerms, accountRdTerms, accounts, type AccountProduct } from './accounts.schema';

const PREFIX: Record<AccountProduct, string> = { SB: 'SB', CD: 'CD', RD: 'RD', FD: 'FD', SHARE: 'SH' };
export const PRODUCT_NAME: Record<AccountProduct, string> = { SB: 'Savings', CD: 'Compulsory thrift', RD: 'Recurring deposit', FD: 'Fixed deposit', SHARE: 'Share capital' };
const SCHEME_FOR: Partial<Record<AccountProduct, string>> = { SB: 'SAVINGS', RD: 'RD', FD: 'FD_2Y' };

type MemberRef = { id: string; memberNo: string; branchId: string };

/**
 * Deposit accounts (backend plan M7): opening savings, RD and FD (the opening money goes through the
 * PostingService), the compulsory-deposit and share accounts opened with the registration fees, and
 * account details. Rates are copied from the deposit scheme when the account opens.
 */
@Injectable()
export class AccountsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(PostingService) private readonly posting: PostingService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** SB-1001, then SB-1001-2 for a later one; RD-1001-01, RD-1001-02…; CD-1001; SH-1001. */
  private async nextAccountNo(tx: DbOrTx, member: MemberRef, product: AccountProduct): Promise<string> {
    const [{ n }] = await tx.select({ n: count() }).from(accounts).where(and(eq(accounts.memberId, member.id), eq(accounts.product, product)));
    const base = `${PREFIX[product]}-${member.memberNo.slice(2)}`; // account number 101001 → SB-1001
    if (product === 'RD' || product === 'FD') return `${base}-${String(n + 1).padStart(2, '0')}`;
    return n ? `${base}-${n + 1}` : base;
  }

  private async insertAccount(tx: DbOrTx, member: MemberRef, product: AccountProduct, scheme?: { id: string; rateBp: number } | null) {
    const accountNo = await this.nextAccountNo(tx, member, product);
    const [row] = await tx
      .insert(accounts)
      .values({ accountNo, memberId: member.id, product, schemeId: scheme?.id ?? null, rateBp: scheme?.rateBp ?? 0, openedOn: this.clock.today(), branchId: member.branchId, balancePaise: 0 })
      .returning();
    return row;
  }

  async open(input: OpenAccountInput, auth: AuthContext, meta: PostingMeta) {
    if (!auth.permissions.has('deposits.create')) throw Errors.forbidden();
    const amount = input.product === 'SB' ? (input.openingDepositPaise ?? 0) : input.product === 'RD' ? input.instalmentPaise! : input.principalPaise!;
    if (amount > 0) assertMayHandle(input.mode, auth);

    const [member] = await this.db.select({ id: members.id, memberNo: members.memberNo, fullName: members.fullName, status: members.status, branchId: members.branchId }).from(members).where(eq(members.memberNo, input.memberNo)).limit(1);
    if (!member) throw Errors.notFound('Member');
    if (member.status !== 'active') throw new AppError(HttpStatus.CONFLICT, 'MEMBER_NOT_ACTIVE', 'Accounts can be opened only for active members.');
    if (input.product === 'SB') {
      const [sb] = await this.db.select({ accountNo: accounts.accountNo }).from(accounts).where(and(eq(accounts.memberId, member.id), eq(accounts.product, 'SB'), eq(accounts.status, 'active'))).limit(1);
      if (sb) throw new AppError(HttpStatus.CONFLICT, 'SB_EXISTS', `${member.memberNo} already has a savings account (${sb.accountNo}).`);
    }
    let sourceId: string | null = null;
    if (amount > 0 && input.mode === 'transfer' && input.sourceAccountNo) {
      const [src] = await this.db.select().from(accounts).where(eq(accounts.accountNo, input.sourceAccountNo)).limit(1);
      if (!src || src.memberId !== member.id || src.product !== 'SB') throw new FieldErrors({ sourceAccountNo: "Pick one of this member's own savings accounts" });
      sourceId = src.id;
    }
    const [scheme] = await this.db.select({ id: depositSchemes.id, rateBp: depositSchemes.rateBp }).from(depositSchemes).where(eq(depositSchemes.code, SCHEME_FOR[input.product]!)).limit(1);
    const today = this.clock.today();

    const { accountId, accountNo, posted } = await this.db.transaction(async (tx) => {
      // One opening at a time per member, so the account numbers don't collide.
      await tx.select({ id: members.id }).from(members).where(eq(members.id, member.id)).for('update');
      const row = await this.insertAccount(tx, member, input.product, scheme);
      if (input.product === 'RD') {
        await tx.insert(accountRdTerms).values({ accountId: row.id, instalmentPaise: input.instalmentPaise!, tenureMonths: input.tenureMonths!, instalmentDay: Math.min(Number(today.slice(8, 10)), 28), maturityDate: addMonths(today, input.tenureMonths!) });
      }
      if (input.product === 'FD') {
        await tx.insert(accountFdTerms).values({ accountId: row.id, principalPaise: input.principalPaise!, termMonths: input.termMonths!, maturityDate: addMonths(today, input.termMonths!), maturityInstruction: input.maturityInstruction ?? 'payout_sb' });
      }
      await this.audit.record(
        { action: 'account.opened', module: 'accounts', actor: { type: 'staff', id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleCode }, record: { type: 'account', id: row.accountNo }, after: { memberNo: member.memberNo, product: input.product, rateBp: row.rateBp }, request: meta },
        tx,
      );
      const p =
        amount > 0
          ? await this.posting.post(
              { type: 'deposit', mode: input.mode, amountPaise: amount, memberId: member.id, accountId: row.id, sourceAccountId: sourceId, reference: input.reference, narration: `${input.product === 'RD' ? 'First instalment' : 'Opening deposit'} · ${row.accountNo}` },
              postingActor(auth),
              meta,
              tx,
            )
          : null;
      return { accountId: row.id, accountNo: row.accountNo, posted: p };
    });
    return {
      account: await this.detail(accountNo),
      receipt: posted ? buildReceipt({ posted, kind: 'deposit', mode: input.mode, amountPaise: amount, reference: input.reference, member: { memberNo: member.memberNo, fullName: member.fullName }, accountId, sourceAccountId: sourceId, auth }) : null,
    };
  }

  /**
   * The compulsory-deposit account every member gets with the registration receipt, and the savings account when there
   * is a monthly deposit to put in it. No share account: the society has no share capital.
   */
  async membershipAccounts(tx: DbOrTx, member: MemberRef, opts: { savings: boolean } = { savings: true }) {
    const find = async (product: AccountProduct) => (await tx.select().from(accounts).where(and(eq(accounts.memberId, member.id), eq(accounts.product, product), eq(accounts.status, 'active'))).limit(1))[0];
    const scheme = async (code: string) => (await tx.select({ id: depositSchemes.id, rateBp: depositSchemes.rateBp }).from(depositSchemes).where(eq(depositSchemes.code, code)).limit(1))[0] ?? null;
    const cd = (await find('CD')) ?? (await this.insertAccount(tx, member, 'CD', await scheme('THRIFT')));
    const sb = (await find('SB')) ?? (opts.savings ? await this.insertAccount(tx, member, 'SB', await scheme('SAVINGS')) : null);
    return { cd, sb };
  }

  async detail(accountNo: string) {
    const [row] = await this.db
      .select({ a: accounts, memberNo: members.memberNo, fullName: members.fullName, mobile: members.mobile, branchName: branches.name })
      .from(accounts)
      .innerJoin(members, eq(members.id, accounts.memberId))
      .innerJoin(branches, eq(branches.id, accounts.branchId))
      .where(eq(accounts.accountNo, accountNo.toUpperCase()))
      .limit(1);
    if (!row) throw Errors.notFound('Account');
    const a = row.a;
    const [[rd], [fd], [paid], [held]] = await Promise.all([
      this.db.select().from(accountRdTerms).where(eq(accountRdTerms.accountId, a.id)),
      this.db.select().from(accountFdTerms).where(eq(accountFdTerms.accountId, a.id)),
      this.db.select({ n: count() }).from(journalLines).where(and(eq(journalLines.accountId, a.id), gt(journalLines.creditPaise, 0))),
      // Withdrawals waiting for a countersign hold their amount.
      this.db.select({ paise: sql<string>`coalesce(sum(${transactions.amountPaise}), 0)` }).from(transactions).where(and(eq(transactions.accountId, a.id), eq(transactions.status, 'pending_countersign'))),
    ]);
    return {
      accountNo: a.accountNo,
      product: a.product,
      productName: PRODUCT_NAME[a.product],
      status: a.status,
      openedOn: a.openedOn,
      closedOn: a.closedOn,
      rateBp: a.rateBp,
      balancePaise: a.balancePaise,
      blockedPaise: a.blockedPaise,
      heldPaise: Number(held.paise),
      availablePaise: a.balancePaise - a.blockedPaise - Number(held.paise),
      member: { memberNo: row.memberNo, fullName: row.fullName, mobile: row.mobile },
      branch: { id: a.branchId, name: row.branchName },
      rd: rd ? { instalmentPaise: rd.instalmentPaise, tenureMonths: rd.tenureMonths, instalmentDay: rd.instalmentDay, maturityDate: rd.maturityDate, paidInstalments: paid.n } : null,
      fd: fd ? { principalPaise: fd.principalPaise, termMonths: fd.termMonths, maturityDate: fd.maturityDate, maturityInstruction: fd.maturityInstruction } : null,
    };
  }
}
