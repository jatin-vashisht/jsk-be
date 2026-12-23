import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { FieldCipher } from '../../common/crypto';
import { toCsv } from '../../common/csv';
import { ageOn, daysBetween, formatDate, monthStart } from '../../common/dates';
import { AppError, Errors, FieldErrors } from '../../common/errors';
import { rupees } from '../../common/money';
import { INDIAN_STATES } from '../../common/states';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { AccountsService } from '../accounts/accounts.service';
import { AuditService } from '../audit/audit.service';
import { FilesService } from '../files/files.service';
import { Notify } from '../notifications/notify';
import { PostingService, type PostingMeta } from '../cash/posting.service';
import { assertMayHandle, postingActor } from '../cash/receipt';
import { branches } from '../settings/settings.schema';
import { SocietyPolicy } from '../settings/society-policy';
import { StaffService } from '../staff/staff.service';
import type { ListMembersQuery, RegisterMemberInput, UpdateMemberInput } from './members.dto';
import { activityTitle, EDITABLE_FIELDS, EDITABLE_ORDER, isNewMember, joinedRange, LOAN_STATUS_TEXT, maskAccount, maskPan, registrationFees, type EditableField } from './members-rules';
import { memberBankAccounts, memberChanges, memberNominees, members, type MemberStatus } from './members.schema';

type Meta = { ip?: string | null; userAgent?: string | null; sessionId?: string | null };
type Member = typeof members.$inferSelect;

const CURRENT: MemberStatus[] = ['active', 'pending_approval', 'dormant'];
const RUNNING_LOANS = ['draft', 'block_pending', 'pending_approval', 'ready_to_issue', 'active'];
const PRODUCT_ORDER = ['SB', 'CD', 'RD', 'FD', 'SHARE'];
const STATUS_LABEL: Record<MemberStatus, string> = { active: 'Active', pending_approval: 'Pending approval', dormant: 'Dormant', deactivated: 'Deactivated', rejected: 'Rejected' };
const KYC_LABEL = { verified: 'Verified', pending: 'Pending', rekyc_due: 'Re-KYC due' } as const;
const RELATION_LABEL = { spouse: 'Spouse', son: 'Son', daughter: 'Daughter', father: 'Father', mother: 'Mother', sibling: 'Brother / Sister', other: 'Other' } as const;
const n = (v: unknown) => Number(v); // SQL sums come back as strings
const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
const closed = () => new AppError(HttpStatus.CONFLICT, 'MEMBER_CLOSED', 'This membership is closed; its record is read-only.');

/**
 * Members & KYC (PRD §5.5–5.10): register, list, profile, edit with history, KYC check, committee
 * decision, deactivation checks. Aadhaar, PAN and bank account numbers are stored encrypted and only
 * ever returned masked. The list, profile and checks read loans and accounts with SQL (read model),
 * as the dashboard does; those modules own all changes to their tables.
 */
@Injectable()
export class MembersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(FieldCipher) private readonly cipher: FieldCipher,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
    @Inject(StaffService) private readonly staff: StaffService,
    @Inject(AccountsService) private readonly accountsService: AccountsService,
    @Inject(PostingService) private readonly posting: PostingService,
    @Inject(Notify) private readonly notify: Notify,
    @Inject(FilesService) private readonly files: FilesService,
  ) {}

  private actor(a: AuthContext) {
    return { type: 'staff' as const, id: a.staff.id, name: a.staff.fullName, role: a.staff.roleCode };
  }

  private async rows<T>(query: SQL, tx: DbOrTx = this.db): Promise<T[]> {
    return (await tx.execute(query)).rows as T[];
  }

  private async findByNo(memberNo: string, tx: DbOrTx = this.db): Promise<Member> {
    const [m] = await tx.select().from(members).where(eq(members.memberNo, memberNo.toUpperCase())).limit(1);
    if (!m) throw Errors.notFound('Member');
    return m;
  }

  /** A staff member's number and name, or null if there is none (or the record is gone). */
  private static person(people: Map<string, { staffNo: string; fullName: string }>, id: string | null) {
    return (id && people.get(id)) || null;
  }

  private static ensureOpen(m: Member) {
    if (m.status === 'deactivated' || m.status === 'rejected') throw closed();
  }

  // ── Form options and registration ──────────────────────────────────────────────────────────
  private async nextMemberNo(tx: DbOrTx = this.db): Promise<string> {
    const [r] = await this.rows<{ next: number }>(sql`select coalesce(max(substring(member_no from 7)::int), 1000) + 1 as next from ${members} where member_no ~ '^JSV-M-[0-9]+$'`, tx);
    return `JSV-M-${String(r.next).padStart(4, '0')}`;
  }

  async formOptions() {
    return {
      nextMemberNo: await this.nextMemberNo(),
      states: [...INDIAN_STATES],
      relations: Object.entries(RELATION_LABEL).map(([value, label]) => ({ value, label })),
      membershipTypes: [
        { value: 'ordinary', label: 'Ordinary', description: 'Voting rights; deposits and loans' },
        { value: 'nominal', label: 'Nominal', description: 'Deposits only; no voting' },
      ],
      fees: await this.policy.registrationFees(),
    };
  }

  async register(input: RegisterMemberInput, actor: AuthContext, meta: Meta) {
    const today = this.clock.today();
    if (ageOn(input.dateOfBirth, today) < 18) throw new FieldErrors({ dateOfBirth: 'Member must be 18 or older' });
    const aadhaarHash = this.cipher.hash(input.aadhaar);
    const panHash = this.cipher.hash(input.pan);

    const memberNo = await this.db.transaction(async (tx) => {
      // One registration at a time gets the next number (and sees the other's Aadhaar/PAN).
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('members.register'))`);
      const [dupAadhaar] = await tx.select({ no: members.memberNo }).from(members).where(eq(members.aadhaarHash, aadhaarHash)).limit(1);
      if (dupAadhaar) throw new FieldErrors({ aadhaar: `This Aadhaar is already registered (${dupAadhaar.no})` }, HttpStatus.CONFLICT);
      const [dupPan] = await tx.select({ no: members.memberNo }).from(members).where(eq(members.panHash, panHash)).limit(1);
      if (dupPan) throw new FieldErrors({ pan: `This PAN is already registered (${dupPan.no})` }, HttpStatus.CONFLICT);

      const no = await this.nextMemberNo(tx);
      const [m] = await tx
        .insert(members)
        .values({
          memberNo: no,
          fullName: input.fullName,
          fatherSpouseName: input.guardianName,
          dateOfBirth: input.dateOfBirth,
          gender: input.gender,
          occupation: input.occupation,
          mobile: input.mobile,
          email: input.email,
          addressLine: input.addressLine,
          locality: input.locality,
          city: input.city,
          state: input.state,
          pinCode: input.pinCode,
          aadhaarEnc: this.cipher.encrypt(input.aadhaar),
          aadhaarLast4: input.aadhaar.slice(-4),
          aadhaarHash,
          panEnc: this.cipher.encrypt(input.pan),
          panLast4: input.pan.slice(-4),
          panHash,
          membershipType: input.membershipType,
          sharesApplied: input.shares,
          status: 'pending_approval',
          kycStatus: 'pending',
          branchId: actor.staff.branchId,
          joinedOn: today,
          registeredByStaffId: actor.staff.id,
        })
        .returning({ id: members.id });
      await tx.insert(memberNominees).values({ memberId: m.id, name: input.nomineeName, relation: input.nomineeRelation, sharePct: 100 });
      await tx.insert(memberBankAccounts).values({
        memberId: m.id,
        bankName: input.bankName,
        ifsc: input.ifsc,
        accountNoEnc: this.cipher.encrypt(input.bankAccount),
        accountLast4: input.bankAccount.slice(-4),
        validFrom: this.clock.now(),
      });
      await this.audit.record(
        {
          action: 'member.registered',
          module: 'members',
          actor: this.actor(actor),
          record: { type: 'member', id: no },
          after: { memberNo: no, fullName: input.fullName, aadhaar: `XXXX XXXX ${input.aadhaar.slice(-4)}`, membershipType: input.membershipType, shares: input.shares },
          request: meta,
        },
        tx,
      );
      if (input.documents) {
        const d = input.documents;
        await this.files.link(tx, { member_photo: d.photo, member_signature: d.signature, member_aadhaar: d.aadhaar, member_pan: d.pan }, { type: 'member', id: m.id, no }, actor);
      }
      await this.notify.emit(tx, { type: 'member.registered', memberNo: no, memberName: input.fullName, byName: actor.staff.fullName });
      return no;
    });
    const fees = registrationFees(input.shares, await this.policy.registrationFees());
    return { member: await this.profile(memberNo), fees, feesCollected: false };
  }

  // ── Registration fees (PRD §5.6 result screen, §6.3) ──────────────────────────────────────
  /**
   * Collects the admission fee, shares, first compulsory deposit and passbook fee on one receipt,
   * opening the compulsory-deposit and share accounts. Once per member.
   */
  async collectFees(memberNo: string, input: { mode: 'cash' | 'upi' | 'cheque' | 'neft'; reference?: string }, auth: AuthContext, meta: PostingMeta) {
    assertMayHandle(input.mode, auth);
    const m = await this.findByNo(memberNo);
    MembersService.ensureOpen(m);
    const already = () => new AppError(HttpStatus.CONFLICT, 'FEES_ALREADY_COLLECTED', `Registration fees were already collected (receipt ${m.feesReceiptNo}).`);
    if (m.feesReceiptNo) throw already();
    const fees = registrationFees(m.sharesApplied, await this.policy.registrationFees());
    const actor = postingActor(auth);

    const done = await this.db.transaction(async (tx) => {
      const [locked] = await tx.select({ receipt: members.feesReceiptNo }).from(members).where(eq(members.id, m.id)).for('update');
      if (locked.receipt) throw already();
      const { cd, share } = await this.accountsService.membershipAccounts(tx, { id: m.id, memberNo: m.memberNo, branchId: m.branchId });
      const receiptNo = await this.posting.nextReceiptNo(tx, 'RCPT');
      let last: Awaited<ReturnType<PostingService['post']>> | null = null;
      for (const line of fees.lines) {
        const target = line.code === 'shares' ? { type: 'share' as const, accountId: share.id } : line.code === 'first_cd' ? { type: 'deposit' as const, accountId: cd.id } : { type: 'fee' as const, accountId: null };
        last = await this.posting.post(
          { ...target, mode: input.mode, amountPaise: line.amountPaise, memberId: m.id, reference: input.reference, receiptNo, narration: `${line.label} · ${m.memberNo}` },
          actor,
          meta,
          tx,
        );
      }
      await tx.update(members).set({ feesReceiptNo: receiptNo, updatedAt: this.clock.now() }).where(eq(members.id, m.id));
      await this.audit.record(
        { action: 'member.fees_collected', module: 'members', actor: this.actor(auth), record: { type: 'member', id: m.memberNo }, after: { receiptNo, totalPaise: fees.totalPaise, mode: input.mode }, request: meta },
        tx,
      );
      return { receiptNo, accounts: [cd.accountNo, share.accountNo], postedAt: last!.postedAt, businessDate: last!.businessDate };
    });
    return {
      ...done,
      postedAt: done.postedAt.toISOString(),
      mode: input.mode,
      reference: input.reference || null,
      lines: fees.lines,
      totalPaise: fees.totalPaise,
      member: { memberNo: m.memberNo, fullName: m.fullName },
      postedBy: { staffNo: auth.staff.staffNo, fullName: auth.staff.fullName },
      branch: { name: auth.staff.branchName },
    };
  }

  // ── List, stats, export ────────────────────────────────────────────────────────────────────
  private listWhere(q: Omit<ListMembersQuery, 'page' | 'pageSize'>): SQL {
    const today = this.clock.today();
    const current = sql`m.status in ('active', 'pending_approval', 'dormant')`;
    const conds: SQL[] = [
      q.status === 'all' ? current : q.status === 'needs_action' ? sql`${current} and (m.status = 'pending_approval' or m.kyc_status in ('pending', 'rekyc_due'))` : sql`m.status = ${q.status}`,
    ];
    if (q.kyc) conds.push(sql`m.kyc_status = ${q.kyc}`);
    if (q.membership) conds.push(sql`m.membership_type = ${q.membership}`);
    const range = joinedRange(q.joined, today);
    if (range.from) conds.push(sql`m.joined_on >= ${range.from}`);
    if (range.before) conds.push(sql`m.joined_on < ${range.before}`);
    if (q.loans === 'active') conds.push(sql`coalesce(la.active, 0) > 0`);
    if (q.loans === 'overdue') conds.push(sql`coalesce(od.emis, 0) > 0`);
    if (q.loans === 'none') conds.push(sql`coalesce(la.active, 0) = 0`);
    if (q.q) {
      const p = like(q.q);
      conds.push(sql`(m.full_name ilike ${p} or m.member_no ilike ${p} or m.mobile like ${p})`);
    }
    return sql.join(conds, sql` and `);
  }

  /** Members with their loan and deposit columns (read model across loans/accounts). */
  private listFrom(): SQL {
    const today = this.clock.today();
    return sql`
      from members m
      join branches b on b.id = m.branch_id
      left join (
        select member_id,
               count(*) filter (where status = 'active') as active,
               coalesce(sum(principal_outstanding_paise) filter (where status = 'active'), 0) as outstanding,
               count(*) filter (where status in ('closed', 'foreclosed')) as closed
        from loans group by member_id
      ) la on la.member_id = m.id
      left join (
        select l.member_id, count(*) as emis, sum(i.emi_paise - i.paid_paise) as paise
        from loan_installments i join loans l on l.id = i.loan_id
        where l.status = 'active' and i.due_date < ${today} and i.paid_paise < i.emi_paise
        group by l.member_id
      ) od on od.member_id = m.id
      left join (
        select member_id, sum(balance_paise) as total from accounts
        where status = 'active' and product in ('SB', 'CD', 'RD', 'FD') group by member_id
      ) dep on dep.member_id = m.id`;
  }

  private async listRows(q: Omit<ListMembersQuery, 'page' | 'pageSize'>, paging?: { limit: number; offset: number }) {
    type Row = {
      member_no: string;
      full_name: string;
      mobile: string;
      joined_on: string;
      membership_type: 'ordinary' | 'nominal';
      kyc_status: 'pending' | 'verified' | 'rekyc_due';
      status: MemberStatus;
      branch_id: string;
      branch_name: string;
      active: number;
      outstanding: number;
      closed: number;
      emis: number;
      overdue: number;
      deposits: number;
    };
    const rows = await this.rows<Row>(sql`
      select m.member_no, m.full_name, m.mobile, m.joined_on::text as joined_on, m.membership_type, m.kyc_status, m.status,
             b.id as branch_id, b.name as branch_name,
             coalesce(la.active, 0) as active, coalesce(la.outstanding, 0) as outstanding, coalesce(la.closed, 0) as closed,
             coalesce(od.emis, 0) as emis, coalesce(od.paise, 0) as overdue, coalesce(dep.total, 0) as deposits
      ${this.listFrom()}
      where ${this.listWhere(q)}
      order by m.joined_on desc, m.member_no desc
      ${paging ? sql`limit ${paging.limit} offset ${paging.offset}` : sql``}`);
    const today = this.clock.today();
    return rows.map((r) => ({
      memberNo: r.member_no,
      fullName: r.full_name,
      mobile: r.mobile,
      joinedOn: r.joined_on,
      isNew: isNewMember(r.joined_on, today),
      membershipType: r.membership_type,
      kycStatus: r.kyc_status,
      status: r.status,
      branch: { id: r.branch_id, name: r.branch_name },
      loans: { active: n(r.active), outstandingPaise: n(r.outstanding), closed: n(r.closed), overdueEmis: n(r.emis), overduePaise: n(r.overdue) },
      depositsPaise: n(r.deposits),
    }));
  }

  async list(q: ListMembersQuery) {
    const [items, [{ total }]] = await Promise.all([
      this.listRows(q, { limit: q.pageSize, offset: (q.page - 1) * q.pageSize }),
      this.rows<{ total: number }>(sql`select count(*)::int as total ${this.listFrom()} where ${this.listWhere(q)}`),
    ]);
    return { items, page: q.page, pageSize: q.pageSize, total };
  }

  async stats() {
    const [r] = await this.rows<{ all: number; joined: number; active: number; needs: number; dormant: number }>(sql`
      select count(*)::int as all,
             count(*) filter (where joined_on >= ${monthStart(this.clock.today())})::int as joined,
             count(*) filter (where status = 'active')::int as active,
             count(*) filter (where status = 'pending_approval' or kyc_status in ('pending', 'rekyc_due'))::int as needs,
             count(*) filter (where status = 'dormant')::int as dormant
      from members where status in ('active', 'pending_approval', 'dormant')`);
    return { all: r.all, joinedThisMonth: r.joined, active: r.active, activePct: r.all ? Math.round((r.active / r.all) * 1000) / 10 : 0, needsAction: r.needs, dormant: r.dormant };
  }

  async exportCsv(q: Omit<ListMembersQuery, 'page' | 'pageSize'>) {
    const rows = await this.listRows(q);
    return toCsv([
      ['Member ID', 'Name', 'Mobile', 'Membership', 'Status', 'KYC', 'Joined on', 'Active loans', 'Outstanding (₹)', 'Overdue EMIs', 'Deposits (₹)', 'Branch'],
      ...rows.map((r) => [
        r.memberNo,
        r.fullName,
        r.mobile,
        r.membershipType === 'ordinary' ? 'Ordinary' : 'Nominal',
        STATUS_LABEL[r.status],
        KYC_LABEL[r.kycStatus],
        r.joinedOn,
        r.loans.active,
        r.loans.outstandingPaise / 100,
        r.loans.overdueEmis,
        r.depositsPaise / 100,
        r.branch.name,
      ]),
    ]);
  }

  // ── Profile ────────────────────────────────────────────────────────────────────────────────
  async profile(memberNo: string) {
    const m = await this.findByNo(memberNo);
    const today = this.clock.today();
    const [[branch], [nominee], [bank], accountRows, loanRows, guaranteeRows, fees, people] = await Promise.all([
      this.db.select({ id: branches.id, name: branches.name }).from(branches).where(eq(branches.id, m.branchId)),
      this.db.select().from(memberNominees).where(eq(memberNominees.memberId, m.id)).orderBy(asc(memberNominees.createdAt)).limit(1),
      this.db.select().from(memberBankAccounts).where(and(eq(memberBankAccounts.memberId, m.id), isNull(memberBankAccounts.validTo))).limit(1),
      this.rows<{ account_no: string; product: string; status: string; balance_paise: number; blocked_paise: number; held: string; rate_bp: number; opened_on: string }>(
        sql`select account_no, product, status, balance_paise, blocked_paise, rate_bp, opened_on::text as opened_on,
                   (select coalesce(sum(h.amount_paise), 0) from transactions h where h.account_id = accounts.id and h.status = 'pending_countersign') as held
            from accounts where member_id = ${m.id}`,
      ),
      this.rows<{
        loan_no: string;
        scheme: string;
        status: string;
        principal_paise: number;
        outstanding: number;
        emi_paise: number;
        tenure_months: number;
        applied_on: string;
        issued_on: string | null;
        emis_paid: number;
        next_due: string | null;
        overdue: number;
      }>(sql`
        select l.loan_no, s.name as scheme, l.status, l.principal_paise, l.principal_outstanding_paise as outstanding, l.emi_paise, l.tenure_months,
               l.applied_on::text as applied_on, l.issued_on::text as issued_on,
               (select count(*) from loan_installments i where i.loan_id = l.id and i.paid_paise >= i.emi_paise)::int as emis_paid,
               (select min(i.due_date)::text from loan_installments i where i.loan_id = l.id and i.paid_paise < i.emi_paise) as next_due,
               (select count(*) from loan_installments i where i.loan_id = l.id and i.paid_paise < i.emi_paise and i.due_date < ${today})::int as overdue
        from loans l join loan_schemes s on s.id = l.scheme_id
        where l.member_id = ${m.id}
        order by l.applied_on desc, l.loan_no desc`),
      this.rows<{ loan_no: string; member_no: string; full_name: string; blocked: number; g_status: string; loan_status: string }>(sql`
        select l.loan_no, bm.member_no, bm.full_name, g.required_block_paise as blocked, g.status as g_status, l.status as loan_status
        from loan_guarantors g join loans l on l.id = g.loan_id join members bm on bm.id = l.member_id
        where g.guarantor_member_id = ${m.id} and g.status in ('proposed', 'blocked') and l.status not in ('closed', 'foreclosed', 'written_off', 'rejected')
        order by l.loan_no`),
      this.policy.registrationFees(),
      this.staff.briefs([m.registeredByStaffId, m.kycVerifiedByStaffId, m.approvedByStaffId].filter((x): x is string => !!x)),
    ]);
    const person = (id: string | null) => MembersService.person(people, id);

    const accountsOut = accountRows
      .map((a) => ({ accountNo: a.account_no, product: a.product, status: a.status, balancePaise: n(a.balance_paise), blockedPaise: n(a.blocked_paise), heldPaise: n(a.held), rateBp: n(a.rate_bp), openedOn: a.opened_on }))
      .sort((x, y) => Number(y.status === 'active') - Number(x.status === 'active') || PRODUCT_ORDER.indexOf(x.product) - PRODUCT_ORDER.indexOf(y.product) || x.accountNo.localeCompare(y.accountNo));
    const deposits = accountsOut.filter((a) => a.status === 'active' && a.product !== 'SHARE');
    const shareCapitalPaise = accountsOut.filter((a) => a.status === 'active' && a.product === 'SHARE').reduce((s, a) => s + a.balancePaise, 0);
    const loansOut = loanRows.map((l) => ({
      loanNo: l.loan_no,
      scheme: l.scheme,
      status: l.status,
      principalPaise: n(l.principal_paise),
      outstandingPaise: n(l.outstanding),
      emiPaise: n(l.emi_paise),
      tenureMonths: l.tenure_months,
      emisPaid: n(l.emis_paid),
      nextDueOn: l.next_due,
      overdueEmis: n(l.overdue),
      appliedOn: l.applied_on,
      issuedOn: l.issued_on,
    }));
    const active = loansOut.filter((l) => l.status === 'active');
    const nextDues = active.map((l) => l.nextDueOn).filter((d): d is string => !!d).sort();

    return {
      id: m.id,
      memberNo: m.memberNo,
      photoUrl: await this.files.photoUrl('member', m.id, 'member_photo'),
      fullName: m.fullName,
      guardianName: m.fatherSpouseName,
      dateOfBirth: m.dateOfBirth,
      age: m.dateOfBirth ? ageOn(m.dateOfBirth, today) : null,
      gender: m.gender,
      maritalStatus: m.maritalStatus,
      occupation: m.occupation,
      mobile: m.mobile,
      email: m.email,
      address: { line: m.addressLine, locality: m.locality, city: m.city, state: m.state, pinCode: m.pinCode },
      membershipType: m.membershipType,
      sharesApplied: m.sharesApplied,
      status: m.status,
      joinedOn: m.joinedOn,
      isNew: isNewMember(m.joinedOn, today),
      branch,
      registeredBy: person(m.registeredByStaffId),
      kyc: {
        status: m.kycStatus,
        method: m.kycMethod,
        verifiedAt: m.kycVerifiedAt?.toISOString() ?? null,
        verifiedBy: person(m.kycVerifiedByStaffId),
        aadhaarMasked: m.aadhaarLast4 ? `XXXX XXXX ${m.aadhaarLast4}` : null,
        panMasked: maskPan(m.panLast4),
      },
      approval: m.approvedOn ? { approvedOn: m.approvedOn, resolutionNo: m.approvalResolutionNo, approvedBy: person(m.approvedByStaffId) } : null,
      rejection: m.rejectedOn ? { rejectedOn: m.rejectedOn, reason: m.rejectionReason } : null,
      deactivatedOn: m.deactivatedOn,
      feesReceiptNo: m.feesReceiptNo,
      bank: bank ? { bankName: bank.bankName, branchName: bank.branchName, ifsc: bank.ifsc, accountMasked: maskAccount(bank.accountLast4)! } : null,
      nominee: nominee ? { name: nominee.name, relation: nominee.relation, dateOfBirth: nominee.dateOfBirth, mobile: nominee.mobile, sharePct: nominee.sharePct } : null,
      summary: {
        depositsPaise: deposits.reduce((s, a) => s + a.balancePaise, 0),
        depositAccounts: deposits.length,
        activeLoans: active.length,
        loanOutstandingPaise: active.reduce((s, l) => s + l.outstandingPaise, 0),
        nextEmiDate: nextDues[0] ?? null,
        shareCapitalPaise,
        shares: Math.floor(shareCapitalPaise / fees.shareValuePaise),
        guaranteeingPaise: guaranteeRows.reduce((s, g) => s + n(g.blocked), 0),
        guaranteeingLoans: guaranteeRows.length,
      },
      accounts: accountsOut,
      loans: loansOut,
      guarantees: guaranteeRows.map((g) => ({ loanNo: g.loan_no, borrower: { memberNo: g.member_no, fullName: g.full_name }, blockedPaise: n(g.blocked), guaranteeStatus: g.g_status, loanStatus: g.loan_status })),
    };
  }

  // ── Edit with history ──────────────────────────────────────────────────────────────────────
  async update(memberNo: string, input: UpdateMemberInput, actor: AuthContext, meta: Meta) {
    const { reason, newBankAccount, ...rest } = input;
    const given = Object.fromEntries(Object.entries({ ...rest, bankAccount: newBankAccount }).filter(([, v]) => v !== undefined)) as Partial<Record<EditableField, string | null>>;
    if (!Object.keys(given).length) throw new AppError(HttpStatus.BAD_REQUEST, 'NOTHING_TO_UPDATE', 'Change at least one detail.');
    const m = await this.findByNo(memberNo);
    MembersService.ensureOpen(m);

    const [[nominee], [bank]] = await Promise.all([
      this.db.select().from(memberNominees).where(eq(memberNominees.memberId, m.id)).orderBy(asc(memberNominees.createdAt)).limit(1),
      this.db.select().from(memberBankAccounts).where(and(eq(memberBankAccounts.memberId, m.id), isNull(memberBankAccounts.validTo))).limit(1),
    ]);
    const current: Record<EditableField, string | null> = {
      mobile: m.mobile,
      email: m.email,
      occupation: m.occupation,
      addressLine: m.addressLine,
      locality: m.locality,
      city: m.city,
      state: m.state,
      pinCode: m.pinCode,
      nomineeName: nominee?.name ?? null,
      nomineeRelation: nominee?.relation ?? null,
      bankName: bank?.bankName ?? null,
      bankBranch: bank?.branchName ?? null,
      ifsc: bank?.ifsc ?? null,
      bankAccount: bank ? this.cipher.decrypt(bank.accountNoEnc) : null,
    };
    const changed = EDITABLE_ORDER.filter((k) => k in given && given[k] !== current[k]);
    if (!changed.length) return this.profile(memberNo);
    const shown = (k: EditableField, v: string | null) => (k === 'bankAccount' && v ? maskAccount(v.slice(-4)) : v);
    const bankChanged = changed.some((k) => ['bankName', 'bankBranch', 'ifsc', 'bankAccount'].includes(k));
    const next = { ...current, ...given };
    if (bankChanged && (!next.bankAccount || !next.ifsc)) {
      throw new FieldErrors(next.bankAccount ? { ifsc: 'IFSC looks like SBIN0001234' } : { newBankAccount: 'Enter the account number' });
    }
    const nomineeChanged = changed.includes('nomineeName') || changed.includes('nomineeRelation');
    if (nomineeChanged && (!next.nomineeName || !next.nomineeRelation)) {
      throw new FieldErrors(next.nomineeName ? { nomineeRelation: 'Select relation' } : { nomineeName: "Enter nominee's name" });
    }

    await this.db.transaction(async (tx) => {
      const now = this.clock.now();
      const memberFields = changed.filter((k) => ['mobile', 'email', 'occupation', 'addressLine', 'locality', 'city', 'state', 'pinCode'].includes(k));
      if (memberFields.length) await tx.update(members).set({ ...Object.fromEntries(memberFields.map((k) => [k, next[k]])), updatedAt: now }).where(eq(members.id, m.id));
      if (nomineeChanged) {
        const values = { name: next.nomineeName!, relation: next.nomineeRelation as typeof memberNominees.$inferInsert.relation };
        if (nominee) await tx.update(memberNominees).set({ ...values, updatedAt: now }).where(eq(memberNominees.id, nominee.id));
        else await tx.insert(memberNominees).values({ memberId: m.id, ...values, sharePct: 100 });
      }
      if (bankChanged) {
        if (bank) await tx.update(memberBankAccounts).set({ validTo: now }).where(eq(memberBankAccounts.id, bank.id));
        await tx.insert(memberBankAccounts).values({
          memberId: m.id,
          bankName: next.bankName,
          branchName: next.bankBranch,
          ifsc: next.ifsc!,
          accountNoEnc: this.cipher.encrypt(next.bankAccount!),
          accountLast4: next.bankAccount!.slice(-4),
          validFrom: now,
        });
      }
      await tx.insert(memberChanges).values(changed.map((k) => ({ memberId: m.id, field: k, oldValue: shown(k, current[k]), newValue: shown(k, next[k]), reason, changedByStaffId: actor.staff.id, changedAt: now })));
      await this.audit.record(
        {
          action: 'member.updated',
          module: 'members',
          actor: this.actor(actor),
          record: { type: 'member', id: m.memberNo },
          before: Object.fromEntries(changed.map((k) => [k, shown(k, current[k])])),
          after: Object.fromEntries(changed.map((k) => [k, shown(k, next[k])])),
          reason,
          request: meta,
        },
        tx,
      );
    });
    return this.profile(memberNo);
  }

  async changes(memberNo: string) {
    const m = await this.findByNo(memberNo);
    const rows = await this.db.select().from(memberChanges).where(eq(memberChanges.memberId, m.id)).orderBy(desc(memberChanges.changedAt));
    rows.sort((a, b) => b.changedAt.getTime() - a.changedAt.getTime() || EDITABLE_ORDER.indexOf(a.field as EditableField) - EDITABLE_ORDER.indexOf(b.field as EditableField));
    const people = await this.staff.briefs([...new Set(rows.map((r) => r.changedByStaffId))]);
    return {
      items: rows.map((r) => ({
        field: r.field,
        label: EDITABLE_FIELDS[r.field as EditableField],
        oldValue: r.oldValue,
        newValue: r.newValue,
        reason: r.reason,
        changedBy: MembersService.person(people, r.changedByStaffId),
        changedAt: r.changedAt.toISOString(),
      })),
    };
  }

  async activity(memberNo: string) {
    const m = await this.findByNo(memberNo);
    const rows = await this.audit.forRecord('member', m.memberNo, 20);
    return { items: rows.map((r) => ({ action: r.action, title: activityTitle(r.action, r.after as Record<string, unknown> | null), at: r.at.toISOString(), by: r.actorName })) };
  }

  // ── KYC check and committee decision ───────────────────────────────────────────────────────
  async verifyKyc(memberNo: string, method: 'in_person' | 'offline_xml' | 'secure_qr' | 'digilocker', actor: AuthContext, meta: Meta) {
    const m = await this.findByNo(memberNo);
    MembersService.ensureOpen(m);
    if (m.kycStatus === 'verified') throw new AppError(HttpStatus.CONFLICT, 'KYC_ALREADY_VERIFIED', 'KYC is already verified.');
    await this.db.transaction(async (tx) => {
      await tx.update(members).set({ kycStatus: 'verified', kycMethod: method, kycVerifiedAt: this.clock.now(), kycVerifiedByStaffId: actor.staff.id, updatedAt: this.clock.now() }).where(eq(members.id, m.id));
      await this.audit.record({ action: 'member.kyc_verified', module: 'members', actor: this.actor(actor), record: { type: 'member', id: m.memberNo }, before: { kycStatus: m.kycStatus }, after: { kycStatus: 'verified', method }, request: meta }, tx);
    });
    return this.profile(memberNo);
  }

  async approve(memberNo: string, input: { approvedOn: string; resolutionNo: string }, actor: AuthContext, meta: Meta) {
    const m = await this.findByNo(memberNo);
    MembersService.ensureOpen(m);
    if (m.status !== 'pending_approval') throw new AppError(HttpStatus.CONFLICT, 'NOT_PENDING', 'This application is not waiting for approval.');
    if (m.kycStatus !== 'verified') throw new AppError(HttpStatus.CONFLICT, 'KYC_NOT_VERIFIED', 'Verify the KYC documents first.');
    if (input.approvedOn > this.clock.today()) throw new FieldErrors({ approvedOn: "The meeting date can't be in the future" });
    if (input.approvedOn < m.joinedOn) throw new FieldErrors({ approvedOn: `The meeting date can't be before the application (${formatDate(m.joinedOn)})` });
    await this.db.transaction(async (tx) => {
      await tx
        .update(members)
        .set({ status: 'active', approvedOn: input.approvedOn, approvalResolutionNo: input.resolutionNo, approvedByStaffId: actor.staff.id, updatedAt: this.clock.now() })
        .where(eq(members.id, m.id));
      await this.audit.record(
        { action: 'member.approved', module: 'members', actor: this.actor(actor), record: { type: 'member', id: m.memberNo }, before: { status: m.status }, after: { status: 'active', approvedOn: input.approvedOn, resolutionNo: input.resolutionNo }, request: meta },
        tx,
      );
    });
    return this.profile(memberNo);
  }

  async reject(memberNo: string, reason: string, actor: AuthContext, meta: Meta) {
    const m = await this.findByNo(memberNo);
    MembersService.ensureOpen(m);
    if (m.status !== 'pending_approval') throw new AppError(HttpStatus.CONFLICT, 'NOT_PENDING', 'This application is not waiting for approval.');
    await this.db.transaction(async (tx) => {
      await tx.update(members).set({ status: 'rejected', rejectedOn: this.clock.today(), rejectionReason: reason, updatedAt: this.clock.now() }).where(eq(members.id, m.id));
      await this.audit.record({ action: 'member.rejected', module: 'members', actor: this.actor(actor), record: { type: 'member', id: m.memberNo }, before: { status: m.status }, after: { status: 'rejected' }, reason, request: meta }, tx);
    });
    return this.profile(memberNo);
  }

  // ── Deactivation checks (PRD §5.10 step 1) ─────────────────────────────────────────────────
  async deactivationChecks(memberNo: string) {
    const m = await this.findByNo(memberNo);
    MembersService.ensureOpen(m);
    const today = this.clock.today();
    const [loanRows, guaranteeRows, accountRows, overdueRows] = await Promise.all([
      this.rows<{ loan_no: string; status: string }>(sql`select loan_no, status from loans where member_id = ${m.id} and status in ${sql.raw(`('${RUNNING_LOANS.join("','")}')`)} order by loan_no`),
      this.rows<{ loan_no: string; running: boolean }>(sql`
        select l.loan_no, (g.status in ('proposed', 'blocked') and l.status not in ('closed', 'foreclosed', 'written_off', 'rejected')) as running
        from loan_guarantors g join loans l on l.id = g.loan_id where g.guarantor_member_id = ${m.id} order by l.loan_no`),
      this.rows<{ account_no: string; product: string; blocked_paise: number }>(sql`select account_no, product, blocked_paise from accounts where member_id = ${m.id} and status = 'active' order by account_no`),
      this.rows<{ loan_no: string; oldest: string }>(sql`
        select l.loan_no, min(i.due_date)::text as oldest from loan_installments i join loans l on l.id = i.loan_id
        where l.member_id = ${m.id} and l.status = 'active' and i.due_date < ${today} and i.paid_paise < i.emi_paise
        group by l.loan_no order by l.loan_no`),
    ]);
    const running = guaranteeRows.filter((g) => g.running);
    const released = guaranteeRows.filter((g) => !g.running);
    const liens = accountRows.filter((a) => n(a.blocked_paise) > 0);
    const checks = [
      { code: 'no_loans', ok: !loanRows.length, title: 'No active or pending loans', detail: loanRows.length ? loanRows.map((l) => `${l.loan_no} (${LOAN_STATUS_TEXT[l.status]})`).join(', ') : 'No running loans' },
      {
        code: 'not_guarantor',
        ok: !running.length,
        title: 'Not a guarantor on any running loan',
        detail: running.length ? `Guaranteeing ${running.map((g) => g.loan_no).join(', ')} — replace the guarantor first` : released.length ? `Guarantee on ${released.at(-1)!.loan_no} released` : 'Never stood guarantee',
      },
      {
        code: 'no_liens',
        ok: !liens.length,
        title: 'No funds blocked as security',
        detail: liens.length ? `${rupees(liens.reduce((s, a) => s + n(a.blocked_paise), 0))} blocked in ${liens.map((a) => a.account_no).join(', ')}` : 'No lien on any deposit account',
      },
      {
        code: 'no_dues',
        ok: !overdueRows.length,
        title: 'No pending EMIs, fees or penalties',
        detail: overdueRows.length ? overdueRows.map((o) => `${o.loan_no} overdue ${daysBetween(o.oldest, today)} days`).join(', ') : 'All dues cleared',
      },
    ];
    const warnings = accountRows
      .filter((a) => a.product === 'FD')
      .map((a) => ({ code: 'premature_fd', title: `Fixed deposit ${a.account_no} will be closed early`, detail: 'Closing it now pays 1% less interest (premature closure)' }));
    const clear = checks.filter((c) => c.ok).length;
    return { checks, warnings, clear, total: checks.length, allClear: clear === checks.length };
  }
}
