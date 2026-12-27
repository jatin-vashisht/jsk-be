import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { AppError, Errors, FieldErrors } from '../../common/errors';
import { rupees } from '../../common/money';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { AccountsService } from '../accounts/accounts.service';
import { accounts } from '../accounts/accounts.schema';
import { ApprovalsService } from '../approvals/approvals.service';
import { AuditService } from '../audit/audit.service';
import { FilesService } from '../files/files.service';
import { Notify } from '../notifications/notify';
import { PostingService, type PostingMeta } from '../cash/posting.service';
import { postingActor } from '../cash/receipt';
import type { Leg } from '../cash/ledger-rules';
import { members } from '../members/members.schema';
import { SocietyPolicy } from '../settings/society-policy';
import { loanSchemes } from '../settings/settings.schema';
import { quote, schedule } from './emi';
import { blockPerGuarantor, eligibleUpTo, EMI_DAYS, firstDueDate, GUARANTOR_BLOCK_BP, LOAN_SHARE_TOP_UP, MAX_GUARANTEES, nextLoanNo, processingFee } from './loans-rules';
import { accountLiens, loanGuarantors, loanInstallments, loans } from './loans.schema';

/** A loan that is still running: a member can have only one, and guarantees on these count. */
export const RUNNING = ['block_pending', 'pending_approval', 'ready_to_issue', 'active'] as const;
export const MIN_LOAN_PAISE = 5_000_00;
const DEPOSIT_PRODUCTS = ['SB', 'CD', 'RD', 'FD'] as const;

type Member = typeof members.$inferSelect;
type Loan = typeof loans.$inferSelect;
type Scheme = typeof loanSchemes.$inferSelect;
export type ApplyInput = {
  memberNo: string;
  schemeCode?: string;
  purpose?: string;
  amountPaise?: number;
  tenureMonths?: number;
  emiDay?: number;
  guarantors?: string[];
  submit: boolean;
  documents?: { applicationForm?: string; incomeProof?: string[] };
};

const n = (v: unknown) => Number(v ?? 0);
export const ratePct = (bp: number) => `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
const orList = (xs: number[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}` : String(xs[0]));

/**
 * Loan origination (PRD §5.13–5.17, §6.4): eligibility, application (draft or submitted),
 * guarantors, blocking guarantor funds (liens), approval with a code, rejection, and issue
 * (disbursal through the PostingService, fee and shares taken out, schedule fixed).
 */
@Injectable()
export class LoansService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PostingService) private readonly posting: PostingService,
    @Inject(AccountsService) private readonly accountsService: AccountsService,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
    @Inject(Notify) private readonly notify: Notify,
    @Inject(FilesService) private readonly files: FilesService,
  ) {}

  onModuleInit() {
    this.approvals.register('loan.approve', {
      permission: 'loans.approve',
      describe: async (loanNo) => {
        const { loan, member } = await this.loanWithMember(loanNo);
        if (loan.status !== 'pending_approval') throw this.notWaiting(loan.loanNo, 'for approval');
        return { recordId: loan.loanNo, amountPaise: loan.principalPaise, text: `Approve ${loan.loanNo} — ${member.fullName} · ${rupees(loan.principalPaise)} · ${loan.tenureMonths} months at ${ratePct(loan.rateBp)}` };
      },
    });
  }

  // ── Lookups ─────────────────────────────────────────────────────────────────────────────────
  private async rows<T>(q: SQL, tx: DbOrTx = this.db): Promise<T[]> {
    return (await tx.execute(q)).rows as T[];
  }

  private async memberByNo(no: string, field = 'memberNo'): Promise<Member> {
    const [m] = await this.db.select().from(members).where(eq(members.memberNo, no.trim().toUpperCase()));
    if (!m) throw field === 'memberNo' ? Errors.notFound('Member') : new FieldErrors({ [field]: `No member ${no}` });
    return m;
  }

  async loanWithMember(loanNo: string) {
    const [row] = await this.db.select({ loan: loans, member: members }).from(loans).innerJoin(members, eq(members.id, loans.memberId)).where(eq(loans.loanNo, loanNo.toUpperCase()));
    if (!row) throw Errors.notFound('Loan');
    return row;
  }

  private notWaiting(loanNo: string, what: string) {
    return new AppError(HttpStatus.CONFLICT, 'LOAN_STAGE', `${loanNo} isn't waiting ${what}.`);
  }

  private async schemes() {
    return this.db.select().from(loanSchemes).where(eq(loanSchemes.active, true)).orderBy(asc(loanSchemes.sortOrder));
  }

  /** Deposits (SB, CD, RD, FD), what is free in them, and shares held. */
  private async depositFacts(memberId: string, tx: DbOrTx = this.db) {
    const [r] = await this.rows<{ savings: string; compulsory: string; deposits: string; free: string; share: string }>(
      sql`
      select coalesce(sum(balance_paise) filter (where product = 'SB'), 0) as savings,
             coalesce(sum(balance_paise) filter (where product = 'CD'), 0) as compulsory,
             coalesce(sum(balance_paise) filter (where product in ('SB', 'CD', 'RD', 'FD')), 0) as deposits,
             coalesce(sum(balance_paise - blocked_paise - (select coalesce(sum(h.amount_paise), 0) from transactions h where h.account_id = a.id and h.status = 'pending_countersign'))
                      filter (where product in ('SB', 'CD', 'RD', 'FD')), 0) as free,
             coalesce(sum(balance_paise) filter (where product = 'SHARE'), 0) as share
      from accounts a where member_id = ${memberId} and status = 'active'`,
      tx,
    );
    const shareValue = (await this.policy.registrationFees()).shareValuePaise;
    return { savingsPaise: n(r.savings), compulsoryPaise: n(r.compulsory), depositsPaise: n(r.deposits), freePaise: n(r.free), shares: Math.floor(n(r.share) / shareValue) };
  }

  private async runningLoanOf(memberId: string, exceptId?: string) {
    const [l] = await this.db
      .select({ id: loans.id, loanNo: loans.loanNo })
      .from(loans)
      .where(and(eq(loans.memberId, memberId), inArray(loans.status, [...RUNNING]), exceptId ? sql`${loans.id} <> ${exceptId}` : undefined))
      .limit(1);
    return l ?? null;
  }

  private async guaranteesInUse(memberId: string, exceptLoanId?: string) {
    const [r] = await this.rows<{ n: number }>(sql`
      select count(*)::int as n from loan_guarantors g join loans l on l.id = g.loan_id
      where g.guarantor_member_id = ${memberId} and g.status in ('proposed', 'blocked') and l.status in ('block_pending', 'pending_approval', 'ready_to_issue', 'active')
        ${exceptLoanId ? sql`and l.id <> ${exceptLoanId}` : sql``}`);
    return r.n;
  }

  private borrowerProblems(m: Member) {
    const p: string[] = [];
    if (m.status === 'pending_approval') p.push('Membership is pending approval');
    else if (m.status === 'dormant') p.push('Membership is dormant');
    else if (m.status !== 'active') p.push('Membership is closed');
    if (m.kycStatus !== 'verified') p.push('KYC documents are not verified');
    return p;
  }

  private async guarantorProblem(g: Member, borrowerId: string, blockPaise: number, exceptLoanId?: string) {
    if (g.id === borrowerId) return "The borrower can't guarantee their own loan";
    if (g.status !== 'active') return `${g.fullName}'s membership isn't active`;
    if ((await this.guaranteesInUse(g.id, exceptLoanId)) >= MAX_GUARANTEES) return `${g.fullName} already guarantees ${MAX_GUARANTEES} loans`;
    const { freePaise } = await this.depositFacts(g.id);
    if (freePaise < blockPaise) return `Only ${rupees(freePaise)} free in deposits — needs ${rupees(blockPaise)}`;
    return null;
  }

  private async deductions(principalPaise: number) {
    const fees = await this.policy.loanFees();
    const feePaise = processingFee(principalPaise, fees.processingFeeBp, fees.processingMinPaise);
    const sharesPaise = LOAN_SHARE_TOP_UP * (await this.policy.registrationFees()).shareValuePaise;
    return { feePaise, sharesPaise, netPaise: principalPaise - feePaise - sharesPaise };
  }

  async quoteFor(principalPaise: number, rateBp: number, months: number) {
    const q = quote(principalPaise, rateBp, months);
    return { ...q, ...(await this.deductions(principalPaise)) };
  }

  // ── Screens' reads ──────────────────────────────────────────────────────────────────────────
  async formOptions() {
    const [schemes, fees, reg] = await Promise.all([this.schemes(), this.policy.loanFees(), this.policy.registrationFees()]);
    return {
      schemes: schemes.map((s) => ({ code: s.code, name: s.name, rateBp: s.rateBp, maxAmountPaise: s.maxAmountPaise, tenuresMonths: s.tenuresMonths, guarantorsRequired: s.guarantorsRequired })),
      emiDays: [...EMI_DAYS],
      processingFee: { bp: fees.processingFeeBp, minPaise: fees.processingMinPaise },
      shareTopUp: { shares: LOAN_SHARE_TOP_UP, valuePaise: reg.shareValuePaise },
      guarantorBlockPct: GUARANTOR_BLOCK_BP / 100,
      maxGuarantees: MAX_GUARANTEES,
      minAmountPaise: MIN_LOAN_PAISE,
      lateFee: { bp: fees.lateFeeBp, graceDays: fees.lateFeeGraceDays },
    };
  }

  async eligibility(memberNo: string) {
    const m = await this.memberByNo(memberNo);
    const [facts, running, [last]] = await Promise.all([
      this.depositFacts(m.id),
      this.runningLoanOf(m.id),
      this.db.select({ closedOn: loans.closedOn }).from(loans).where(and(eq(loans.memberId, m.id), inArray(loans.status, ['closed', 'foreclosed']))).orderBy(sql`${loans.closedOn} desc nulls last`).limit(1),
    ]);
    const problems = this.borrowerProblems(m);
    if (running) problems.push(`Running loan ${running.loanNo} — close it before a new one`);
    return {
      member: { memberNo: m.memberNo, fullName: m.fullName, mobile: m.mobile, status: m.status, kycStatus: m.kycStatus, joinedOn: m.joinedOn },
      ...facts,
      runningLoan: running?.loanNo ?? null,
      lastClosedOn: last?.closedOn ?? null,
      eligibleUpToPaise: eligibleUpTo(facts.depositsPaise, Number.MAX_SAFE_INTEGER),
      problems,
    };
  }

  async guarantorCheck(memberNo: string, borrowerNo: string, amountPaise: number, loanNo?: string) {
    const [g, b] = [await this.memberByNo(memberNo), await this.memberByNo(borrowerNo)];
    const except = loanNo ? (await this.loanWithMember(loanNo)).loan.id : undefined;
    const blockPaise = blockPerGuarantor(amountPaise);
    const [facts, inUse, problem] = await Promise.all([this.depositFacts(g.id), this.guaranteesInUse(g.id, except), this.guarantorProblem(g, b.id, blockPaise, except)]);
    return { member: { memberNo: g.memberNo, fullName: g.fullName, mobile: g.mobile }, guaranteesInUse: inUse, maxGuarantees: MAX_GUARANTEES, freePaise: facts.freePaise, blockPaise, eligible: !problem, problem };
  }

  // ── Apply (draft or submit) ─────────────────────────────────────────────────────────────────
  async create(input: ApplyInput, auth: AuthContext, meta: PostingMeta) {
    const m = await this.memberByNo(input.memberNo, 'memberNo');
    const running = await this.runningLoanOf(m.id);
    if (running) throw this.runningLoanError(m, running.loanNo);
    const plan = await this.plan(input, m);
    const loanNo = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('loans.number'))`);
      const year = Number(this.clock.today().slice(0, 4));
      const [last] = await this.rows<{ n: number | null }>(sql`select max(split_part(loan_no, '-', 3)::int) as n from loans where loan_no like ${`LN-${year}-%`}`, tx);
      const no = nextLoanNo(year, last.n);
      const [loan] = await tx
        .insert(loans)
        .values({ loanNo: no, memberId: m.id, branchId: m.branchId, appliedOn: this.clock.today(), createdByStaffId: auth.staff.id, ...plan.values })
        .returning();
      await this.saveGuarantors(tx, loan.id, plan.guarantors, plan.values.principalPaise);
      await this.linkDocuments(tx, input, { type: 'loan', id: loan.id, no }, auth);
      await this.audit.record(this.auditOf(input.submit ? 'loan.applied' : 'loan.draft_saved', no, auth, meta, { amountPaise: loan.principalPaise, scheme: plan.scheme.code }), tx);
      return no;
    });
    return this.view(loanNo);
  }

  async update(loanNo: string, input: ApplyInput, auth: AuthContext, meta: PostingMeta) {
    const { loan } = await this.loanWithMember(loanNo);
    if (loan.status !== 'draft') throw new AppError(HttpStatus.CONFLICT, 'LOAN_STAGE', 'Only a draft can be changed.');
    const m = await this.memberByNo(input.memberNo, 'memberNo');
    const running = await this.runningLoanOf(m.id, loan.id);
    if (running) throw this.runningLoanError(m, running.loanNo);
    const plan = await this.plan(input, m, loan.id);
    await this.db.transaction(async (tx) => {
      await tx.update(loans).set({ memberId: m.id, branchId: m.branchId, ...plan.values }).where(eq(loans.id, loan.id));
      await tx.delete(loanGuarantors).where(eq(loanGuarantors.loanId, loan.id));
      await this.saveGuarantors(tx, loan.id, plan.guarantors, plan.values.principalPaise);
      await this.linkDocuments(tx, input, { type: 'loan', id: loan.id, no: loan.loanNo }, auth);
      await this.audit.record(this.auditOf(input.submit ? 'loan.applied' : 'loan.draft_saved', loan.loanNo, auth, meta, { amountPaise: plan.values.principalPaise, scheme: plan.scheme.code }), tx);
    });
    return this.view(loan.loanNo);
  }

  /** Files uploaded on the New loan form (module 13) become the loan's documents. */
  private async linkDocuments(tx: DbOrTx, input: ApplyInput, owner: { type: 'loan'; id: string; no: string }, auth: AuthContext) {
    const d = input.documents;
    if (d) await this.files.link(tx, { loan_application: d.applicationForm, loan_income_proof: d.incomeProof }, owner, auth);
  }

  private runningLoanError(m: Member, loanNo: string) {
    return new AppError(HttpStatus.CONFLICT, 'RUNNING_LOAN', `${m.fullName} already has a running loan (${loanNo}). Close it before a new one.`);
  }

  /** Works out the loan's terms; when submitting, checks everything (PRD §5.13 rules). */
  private async plan(input: ApplyInput, m: Member, exceptLoanId?: string) {
    const all = await this.schemes();
    const scheme: Scheme = all.find((s) => s.code === input.schemeCode) ?? all[0];
    const principalPaise = input.amountPaise ?? MIN_LOAN_PAISE;
    const tenureMonths = input.tenureMonths ?? scheme.tenuresMonths[0];
    const guarantors = [];
    for (const [i, no] of (input.guarantors ?? []).entries()) guarantors.push({ i, member: await this.memberByNo(no, `guarantors.${i}`) });

    if (input.submit) {
      const errors: Record<string, string> = {};
      if (input.schemeCode && !all.some((s) => s.code === input.schemeCode)) errors.schemeCode = 'Pick a loan scheme';
      if ((input.purpose ?? '').trim().length < 3) errors.purpose = 'Say what the loan is for';
      const facts = await this.depositFacts(m.id);
      const limit = eligibleUpTo(facts.depositsPaise, scheme.maxAmountPaise);
      if (principalPaise < MIN_LOAN_PAISE) errors.amountPaise = `Ask for at least ${rupees(MIN_LOAN_PAISE)}`;
      else if (principalPaise > limit) errors.amountPaise = `Up to ${rupees(limit)} for this member`;
      if (!scheme.tenuresMonths.includes(tenureMonths)) errors.tenureMonths = `Pick ${orList(scheme.tenuresMonths)} months`;
      if (guarantors.length !== scheme.guarantorsRequired) errors.guarantors = `${scheme.guarantorsRequired} guarantor${scheme.guarantorsRequired === 1 ? ' is' : 's are'} needed`;
      for (const g of guarantors) {
        const problem = guarantors.findIndex((x) => x.member.id === g.member.id) !== g.i ? `${g.member.fullName} is listed twice` : await this.guarantorProblem(g.member, m.id, blockPerGuarantor(principalPaise), exceptLoanId);
        if (problem) errors[`guarantors.${g.i}`] = problem;
      }
      const problems = this.borrowerProblems(m);
      if (problems.length) errors.memberNo = problems[0];
      if (Object.keys(errors).length) throw new FieldErrors(errors);
    }
    const q = quote(principalPaise, scheme.rateBp, tenureMonths);
    return {
      scheme,
      guarantors: guarantors.map((g) => g.member),
      values: {
        schemeId: scheme.id,
        purpose: (input.purpose ?? '').trim(),
        principalPaise,
        rateBp: scheme.rateBp,
        tenureMonths,
        emiDay: input.emiDay ?? 5,
        emiPaise: q.emiPaise,
        status: (input.submit ? 'block_pending' : 'draft') as Loan['status'],
      },
    };
  }

  private async saveGuarantors(tx: DbOrTx, loanId: string, people: Member[], principalPaise: number) {
    if (people.length) await tx.insert(loanGuarantors).values(people.map((g) => ({ loanId, guarantorMemberId: g.id, requiredBlockPaise: blockPerGuarantor(principalPaise) })));
  }

  private auditOf(action: string, loanNo: string, auth: AuthContext, meta: PostingMeta, after?: unknown, extra: { otpVerified?: boolean; reason?: string } = {}) {
    return {
      action,
      module: 'loans',
      actor: { type: 'staff' as const, id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleName },
      record: { type: 'loan', id: loanNo },
      after,
      request: meta,
      ...extra,
    };
  }

  /** The application as the screens show it after a save. */
  async view(loanNo: string) {
    const { loan } = await this.loanWithMember(loanNo);
    return { loanNo: loan.loanNo, status: loan.status, rateBp: loan.rateBp, quote: await this.quoteFor(loan.principalPaise, loan.rateBp, loan.tenureMonths), blockPerGuarantorPaise: blockPerGuarantor(loan.principalPaise) };
  }

  // ── Block guarantor funds ───────────────────────────────────────────────────────────────────
  private async guarantorsOf(loanId: string, tx: DbOrTx = this.db) {
    return tx
      .select({ g: loanGuarantors, member: members })
      .from(loanGuarantors)
      .innerJoin(members, eq(members.id, loanGuarantors.guarantorMemberId))
      .where(eq(loanGuarantors.loanId, loanId))
      .orderBy(asc(members.memberNo));
  }

  private async freeAccounts(memberId: string, tx: DbOrTx = this.db) {
    return this.rows<{ id: string; account_no: string; product: string; balance: string; free: string }>(
      sql`
      select a.id, a.account_no, a.product, a.balance_paise as balance,
             a.balance_paise - a.blocked_paise - (select coalesce(sum(h.amount_paise), 0) from transactions h where h.account_id = a.id and h.status = 'pending_countersign') as free
      from accounts a where a.member_id = ${memberId} and a.status = 'active' and a.product in ('SB', 'CD', 'RD', 'FD') order by a.account_no`,
      tx,
    );
  }

  async blockOptions(loanNo: string) {
    const { loan } = await this.loanWithMember(loanNo);
    const people = await this.guarantorsOf(loan.id);
    return {
      loanNo: loan.loanNo,
      status: loan.status,
      guarantors: await Promise.all(
        people.map(async ({ g, member }) => {
          const [liens, accts] = await Promise.all([this.db.select().from(accountLiens).where(and(eq(accountLiens.loanId, loan.id), eq(accountLiens.guarantorMemberId, member.id), eq(accountLiens.status, 'active'))), this.freeAccounts(member.id)]);
          return {
            memberNo: member.memberNo,
            fullName: member.fullName,
            requiredPaise: g.requiredBlockPaise,
            blockedPaise: liens.reduce((s, l) => s + l.amountPaise, 0),
            guaranteesInUse: await this.guaranteesInUse(member.id),
            accounts: accts.map((a) => ({ accountNo: a.account_no, product: a.product, balancePaise: n(a.balance), freePaise: n(a.free) })),
          };
        }),
      ),
    };
  }

  async block(loanNo: string, input: { blocks: { memberNo: string; accountNo: string; amountPaise: number }[] }, auth: AuthContext, meta: PostingMeta) {
    const { loan, member: borrower } = await this.loanWithMember(loanNo);
    return this.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(loans).where(eq(loans.id, loan.id)).for('update');
      if (locked.status !== 'block_pending') throw this.notWaiting(loan.loanNo, 'for guarantor funds');
      const people = await this.guarantorsOf(loan.id, tx);
      const nos = input.blocks.map((b) => b.accountNo.toUpperCase());
      const accts = nos.length ? await tx.select().from(accounts).where(inArray(accounts.accountNo, nos)).orderBy(accounts.id).for('update') : [];
      const errors: Record<string, string> = {};
      const given = new Map<string, number>();
      const usedInAccount = new Map<string, number>();
      for (const [i, b] of input.blocks.entries()) {
        const who = people.find((p) => p.member.memberNo === b.memberNo.toUpperCase());
        const a = accts.find((x) => x.accountNo === b.accountNo.toUpperCase());
        if (!who) {
          errors[`blocks.${i}.memberNo`] = `${b.memberNo} isn't a guarantor on this loan`;
          continue;
        }
        if (!a || a.memberId !== who.member.id || !(DEPOSIT_PRODUCTS as readonly string[]).includes(a.product) || a.status !== 'active') {
          errors[`blocks.${i}.accountNo`] = `${b.accountNo.toUpperCase()} isn't ${who.member.fullName}'s account`;
          continue;
        }
        const [free] = (await this.freeAccounts(who.member.id, tx)).filter((x) => x.id === a.id);
        const already = usedInAccount.get(a.id) ?? 0;
        if (b.amountPaise + already > n(free.free)) errors[`blocks.${i}.amountPaise`] = `Only ${rupees(Math.max(0, n(free.free) - already))} is free in ${a.accountNo}`;
        usedInAccount.set(a.id, already + b.amountPaise);
        given.set(who.member.id, (given.get(who.member.id) ?? 0) + b.amountPaise);
      }
      if (Object.keys(errors).length) throw new FieldErrors(errors);
      const short = people.find((p) => (given.get(p.member.id) ?? 0) !== p.g.requiredBlockPaise);
      if (short) throw new FieldErrors({ blocks: `${short.member.fullName} needs ${rupees(short.g.requiredBlockPaise)} blocked (${rupees(given.get(short.member.id) ?? 0)} given)` });

      for (const b of input.blocks) {
        const a = accts.find((x) => x.accountNo === b.accountNo.toUpperCase())!;
        await tx.insert(accountLiens).values({ accountId: a.id, loanId: loan.id, guarantorMemberId: a.memberId, amountPaise: b.amountPaise, createdByStaffId: auth.staff.id });
        await tx.update(accounts).set({ blockedPaise: sql`${accounts.blockedPaise} + ${b.amountPaise}` }).where(eq(accounts.id, a.id));
      }
      await tx.update(loanGuarantors).set({ status: 'blocked' }).where(eq(loanGuarantors.loanId, loan.id));
      await tx.update(loans).set({ status: 'pending_approval' }).where(eq(loans.id, loan.id));
      const total = input.blocks.reduce((s, b) => s + b.amountPaise, 0);
      await this.audit.record(this.auditOf('loan.funds_blocked', loan.loanNo, auth, meta, { blockedPaise: total, accounts: nos }), tx);
      await this.notify.emit(tx, { type: 'loan.awaiting_approval', loanNo: loan.loanNo, memberName: borrower.fullName, amountPaise: loan.principalPaise, byName: auth.staff.fullName });
      return { loanNo: loan.loanNo, status: 'pending_approval' as const, blockedPaise: total };
    });
  }

  /** Releases every active lien of a loan (rejection, closure). */
  async releaseLiens(tx: DbOrTx, loanId: string) {
    const active = await tx.select().from(accountLiens).where(and(eq(accountLiens.loanId, loanId), eq(accountLiens.status, 'active')));
    for (const l of active) await tx.update(accounts).set({ blockedPaise: sql`greatest(${accounts.blockedPaise} - ${l.amountPaise}, 0)` }).where(eq(accounts.id, l.accountId));
    await tx.update(accountLiens).set({ status: 'released', releasedAt: this.clock.now() }).where(and(eq(accountLiens.loanId, loanId), eq(accountLiens.status, 'active')));
    await tx.update(loanGuarantors).set({ status: 'released' }).where(eq(loanGuarantors.loanId, loanId));
  }

  // ── Approve, reject ─────────────────────────────────────────────────────────────────────────
  async approve(loanNo: string, input: { challengeId: string; otp: string }, auth: AuthContext, meta: PostingMeta) {
    const { loan, member } = await this.loanWithMember(loanNo);
    if (loan.status !== 'pending_approval') throw this.notWaiting(loan.loanNo, 'for approval');
    await this.approvals.confirm(input.challengeId, input.otp, { action: 'loan.approve', recordId: loan.loanNo, amountPaise: loan.principalPaise }, auth);
    const today = this.clock.today();
    await this.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(loans).where(eq(loans.id, loan.id)).for('update');
      if (locked.status !== 'pending_approval') throw this.notWaiting(loan.loanNo, 'for approval');
      await tx.update(loans).set({ status: 'ready_to_issue', approvedOn: today, approvedByStaffId: auth.staff.id }).where(eq(loans.id, loan.id));
      await this.audit.record(this.auditOf('loan.approved', loan.loanNo, auth, meta, { amountPaise: loan.principalPaise }, { otpVerified: true }), tx);
      if (loan.createdByStaffId !== auth.staff.id) {
        await this.notify.emit(tx, { type: 'loan.decided', loanNo: loan.loanNo, memberName: member.fullName, approved: true, reason: null, toStaffId: loan.createdByStaffId, byName: auth.staff.fullName });
      }
    });
    return { loanNo: loan.loanNo, status: 'ready_to_issue' as const, approvedOn: today, approvedBy: { staffNo: auth.staff.staffNo, fullName: auth.staff.fullName } };
  }

  async reject(loanNo: string, reason: string, auth: AuthContext, meta: PostingMeta) {
    const { loan, member } = await this.loanWithMember(loanNo);
    await this.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(loans).where(eq(loans.id, loan.id)).for('update');
      if (!['block_pending', 'pending_approval', 'ready_to_issue'].includes(locked.status)) throw new AppError(HttpStatus.CONFLICT, 'LOAN_STAGE', `${loan.loanNo} can't be rejected now.`);
      await this.releaseLiens(tx, loan.id);
      await tx.update(loans).set({ status: 'rejected', decisionReason: reason }).where(eq(loans.id, loan.id));
      await this.audit.record(this.auditOf('loan.rejected', loan.loanNo, auth, meta, undefined, { reason }), tx);
      if (loan.createdByStaffId !== auth.staff.id) {
        await this.notify.emit(tx, { type: 'loan.decided', loanNo: loan.loanNo, memberName: member.fullName, approved: false, reason, toStaffId: loan.createdByStaffId, byName: auth.staff.fullName });
      }
    });
    return { loanNo: loan.loanNo, status: 'rejected' as const, reason };
  }

  // ── Issue ───────────────────────────────────────────────────────────────────────────────────
  async issue(loanNo: string, input: { payout: 'savings' | 'neft' | 'cash'; reference?: string }, auth: AuthContext, meta: PostingMeta) {
    const { loan, member } = await this.loanWithMember(loanNo);
    if (loan.status !== 'ready_to_issue') throw new AppError(HttpStatus.CONFLICT, 'LOAN_STAGE', `${loan.loanNo} isn't ready to issue.`);
    const d = await this.deductions(loan.principalPaise);
    const [sb] = await this.db.select().from(accounts).where(and(eq(accounts.memberId, member.id), eq(accounts.product, 'SB'), eq(accounts.status, 'active'))).limit(1);
    if (input.payout === 'savings' && !sb) throw new FieldErrors({ payout: `${member.fullName} has no savings account: open one, or pay by NEFT` });
    if (input.payout === 'cash') {
      const cap = await this.policy.cashPayoutCapPaise();
      if (d.netPaise > cap) throw new FieldErrors({ payout: `Cash payouts above ${rupees(cap)} must be paid by transfer or NEFT` });
    }
    if (input.payout === 'neft' && (input.reference ?? '').trim().length < 4) throw new FieldErrors({ reference: 'Enter the UPI / bank reference' });
    const today = this.clock.today();
    const first = firstDueDate(today, loan.emiDay);

    const done = await this.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(loans).where(eq(loans.id, loan.id)).for('update');
      if (locked.status !== 'ready_to_issue') throw new AppError(HttpStatus.CONFLICT, 'LOAN_STAGE', `${loan.loanNo} isn't ready to issue.`);
      const { share } = await this.accountsService.membershipAccounts(tx, { id: member.id, memberNo: member.memberNo, branchId: member.branchId });
      const payoutSide: Omit<Leg, 'debitPaise' | 'creditPaise'> = input.payout === 'savings' ? { gl: 'SB', accountId: sb.id } : { gl: input.payout === 'cash' ? 'CASH' : 'BANK' };
      const legs: Leg[] = [
        { gl: 'LOANS', loanId: loan.id, debitPaise: loan.principalPaise, creditPaise: 0 },
        { ...payoutSide, debitPaise: 0, creditPaise: d.netPaise },
        { gl: 'FEE_INCOME', debitPaise: 0, creditPaise: d.feePaise },
        { gl: 'SHARE', accountId: share.id, debitPaise: 0, creditPaise: d.sharesPaise },
      ];
      const posted = await this.posting.postLoan(
        tx,
        {
          type: 'disbursal',
          mode: input.payout === 'savings' ? 'transfer' : input.payout,
          amountPaise: loan.principalPaise,
          memberId: member.id,
          loanId: loan.id,
          accountId: input.payout === 'savings' ? sb.id : null,
          legs,
          narration: `Loan ${loan.loanNo} issued · fee ${rupees(d.feePaise)} and ${LOAN_SHARE_TOP_UP} shares deducted`,
          reference: input.reference,
        },
        postingActor(auth),
        meta,
      );
      const rows = schedule(loan.principalPaise, loan.rateBp, loan.tenureMonths, first);
      await tx.insert(loanInstallments).values(rows.map((r) => ({ loanId: loan.id, n: r.n, dueDate: r.dueDate, emiPaise: r.emiPaise, principalPaise: r.principalPaise, interestPaise: r.interestPaise })));
      await tx
        .update(loans)
        .set({ status: 'active', issuedOn: today, issuedByStaffId: auth.staff.id, principalOutstandingPaise: loan.principalPaise, payoutMode: input.payout, feePaise: d.feePaise, sharesPaise: d.sharesPaise, netPaidPaise: d.netPaise })
        .where(eq(loans.id, loan.id));
      await this.audit.record(this.auditOf('loan.issued', loan.loanNo, auth, meta, { voucherNo: posted.receiptNo, netPaise: d.netPaise, payout: input.payout }), tx);
      return posted;
    });
    const after = sb ? done.balances.get(sb.id) : undefined;
    return {
      loanNo: loan.loanNo,
      status: 'active' as const,
      voucherNo: done.receiptNo!,
      txnNo: done.txnNo,
      principalPaise: loan.principalPaise,
      ...d,
      account: input.payout === 'savings' && after ? { accountNo: after.accountNo, balanceAfterPaise: after.afterPaise } : null,
      firstDueDate: first,
      emiPaise: loan.emiPaise,
    };
  }
}
