import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, count, desc, eq, ilike, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { toCsv } from '../../common/csv';
import { FieldCipher } from '../../common/crypto';
import { AppError, Errors, FieldErrors } from '../../common/errors';
import { maskEmail } from '../../common/patterns';
import { ENV, type Env } from '../../config/env';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { Mailer } from '../../infra/mail/mailer';
import { roles } from '../access/access.schema';
import { AccessService } from '../access/access.service';
import { matrixFrom, overridesFor, PERMISSION_MODULES, ROLE_DEFAULTS, ROLES, type PermissionMatrix, type RoleCode } from '../access/permissions';
import { AuditService } from '../audit/audit.service';
import { FilesService } from '../files/files.service';
import { sessions } from '../auth/auth.schema';
import { describeDevice } from '../auth/device';
import { hashPassword } from '../auth/password';
import { SessionService } from '../auth/session.service';
import { counterLabel, statusLabel, type TxnRow } from '../cash/txn-labels';
import { branches, roleDefaultLimits, societySettings } from '../settings/settings.schema';
import { ASSIGNABLE_ROLES, type CreateStaffInput, type UpdateStaffInput } from './staff.dto';
import { ageOn, LOGIN_HOURS, LOGIN_HOURS_PRESETS, loginHoursLabel, maskAadhaar, nextStaffNo, temporaryPassword, type LoginHoursPreset } from './staff-rules';
import { EMPLOYMENT_TYPES, staff, staffCredentials, staffDrafts, staffPermissionOverrides, type LimitCounts } from './staff.schema';

type Meta = { ip?: string | null; userAgent?: string | null; sessionId?: string | null };
type ListQuery = { tab: 'all' | 'active' | 'disabled'; role?: string; branchId?: string; q?: string; page: number; pageSize: number };

const DEFAULT_COUNTS: LimitCounts = { deposits: true, withdrawals: true, emis: true, fees: true, transfers: false };
const MAX_DRAFT_BYTES = 16_000;
const manager = alias(staff, 'manager');
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/**
 * Staff accounts (PRD §5.29–5.31). Super admin only. Every change is audited; identity numbers are
 * stored encrypted and never returned in full; temporary passwords are shown once and emailed.
 */
@Injectable()
export class StaffService {
  private readonly logger = new Logger('StaffService');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(FieldCipher) private readonly cipher: FieldCipher,
    @Inject(Mailer) private readonly mailer: Mailer,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(FilesService) private readonly files: FilesService,
  ) {}

  // ── Form options ───────────────────────────────────────────────────────────────────────────
  async formOptions() {
    const [allNos, seats, limits, branchRows, managers] = await Promise.all([
      this.db.select({ staffNo: staff.staffNo }).from(staff),
      this.seats(),
      this.db.select().from(roleDefaultLimits),
      this.db.select({ id: branches.id, code: branches.code, name: branches.name, kind: branches.kind }).from(branches).where(eq(branches.active, true)).orderBy(asc(branches.sortOrder), asc(branches.name)),
      this.db
        .select({ id: staff.id, staffNo: staff.staffNo, fullName: staff.fullName, roleCode: staff.roleCode, roleName: roles.name })
        .from(staff)
        .innerJoin(roles, eq(roles.code, staff.roleCode))
        .where(and(eq(staff.status, 'active'), inArray(staff.roleCode, ['SUPER_ADMIN', 'BRANCH_MANAGER'])))
        .orderBy(asc(staff.staffNo)),
    ]);
    return {
      nextStaffNo: nextStaffNo(allNos.map((s) => s.staffNo)),
      seats,
      roles: ROLES.filter((r) => (ASSIGNABLE_ROLES as readonly string[]).includes(r.code)).map((r) => {
        const l = limits.find((x) => x.roleCode === r.code);
        return { ...r, permissions: matrixFrom(new Set(ROLE_DEFAULTS[r.code])), defaultLimit: { dailyPaise: l?.dailyLimitPaise ?? 0, maxSinglePaise: l?.maxSinglePaise ?? 0 } };
      }),
      branches: branchRows,
      reportsTo: managers.map((m) => ({ id: m.id, staffNo: m.staffNo, fullName: m.fullName, role: { code: m.roleCode, name: m.roleName } })),
      loginHours: LOGIN_HOURS_PRESETS.map((value) => ({ value, label: LOGIN_HOURS[value].label })),
      employmentTypes: [...EMPLOYMENT_TYPES],
      defaultLimitCounts: DEFAULT_COUNTS,
    };
  }

  private async seats(tx: DbOrTx = this.db) {
    const [[used], [settings]] = await Promise.all([
      tx.select({ n: count() }).from(staff).where(inArray(staff.status, ['active', 'disabled'])),
      tx.select({ limit: societySettings.staffSeatLimit }).from(societySettings).limit(1),
    ]);
    return { used: used.n, limit: settings?.limit ?? 15 };
  }

  // ── Facts other modules need (Settings) ────────────────────────────────────────────────────
  /** Staff number and name by id ("last changed by"). */
  async briefs(ids: string[]): Promise<Map<string, { staffNo: string; fullName: string }>> {
    if (!ids.length) return new Map();
    const rows = await this.db.select({ id: staff.id, staffNo: staff.staffNo, fullName: staff.fullName }).from(staff).where(inArray(staff.id, ids));
    return new Map(rows.map((r) => [r.id, { staffNo: r.staffNo, fullName: r.fullName }]));
  }

  /** Active staff per role (Daily limit rules → "Staff" column). */
  async activeCountByRole(): Promise<Record<string, number>> {
    const rows = await this.db.select({ role: staff.roleCode, n: count() }).from(staff).where(eq(staff.status, 'active')).groupBy(staff.roleCode);
    return Object.fromEntries(rows.map((r) => [r.role, r.n]));
  }

  /** Active and disabled staff per branch (a branch with anyone on it can't be closed). */
  async countByBranch(tx: DbOrTx = this.db): Promise<Record<string, number>> {
    const rows = await tx.select({ branchId: staff.branchId, n: count() }).from(staff).where(inArray(staff.status, ['active', 'disabled'])).groupBy(staff.branchId);
    return Object.fromEntries(rows.map((r) => [r.branchId, r.n]));
  }

  // ── List, stats, export ────────────────────────────────────────────────────────────────────
  private listWhere(q: Omit<ListQuery, 'page' | 'pageSize'>): SQL | undefined {
    const conds: (SQL | undefined)[] = [q.tab === 'all' ? ne(staff.status, 'draft') : eq(staff.status, q.tab)];
    if (q.role) conds.push(eq(staff.roleCode, q.role));
    if (q.branchId) conds.push(eq(staff.branchId, q.branchId));
    if (q.q) {
      const like = `%${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      conds.push(or(ilike(staff.fullName, like), ilike(staff.username, like), ilike(staff.staffNo, like)));
    }
    return and(...conds);
  }

  private lastSignIn() {
    return sql<Date | null>`(select max(s.created_at) from ${sessions} s where s.subject_type = 'staff' and s.subject_id = ${staff.id})`.mapWith((v) => (v ? new Date(v) : null));
  }

  private listSelect() {
    return this.db
      .select({
        id: staff.id,
        staffNo: staff.staffNo,
        username: staff.username,
        fullName: staff.fullName,
        roleCode: staff.roleCode,
        roleName: roles.name,
        branchId: staff.branchId,
        branchName: branches.name,
        status: staff.status,
        mobile: staff.mobile,
        email: staff.email,
        counterLabel: staff.counterLabel,
        lastSignInAt: this.lastSignIn(),
      })
      .from(staff)
      .innerJoin(roles, eq(roles.code, staff.roleCode))
      .innerJoin(branches, eq(branches.id, staff.branchId));
  }

  async list(q: ListQuery) {
    const where = this.listWhere(q);
    const [rows, [{ n }]] = await Promise.all([
      this.listSelect().where(where).orderBy(asc(staff.staffNo)).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
      this.db.select({ n: count() }).from(staff).where(where),
    ]);
    const today = this.clock.today();
    return {
      items: rows.map((r) => ({
        id: r.id,
        staffNo: r.staffNo,
        username: r.username,
        fullName: r.fullName,
        role: { code: r.roleCode, name: r.roleName },
        branch: { id: r.branchId, name: r.branchName },
        status: r.status,
        mobile: r.mobile,
        counterLabel: r.counterLabel,
        lastSignInAt: iso(r.lastSignInAt),
        signedInToday: !!r.lastSignInAt && this.dateOf(r.lastSignInAt) === today,
      })),
      total: n,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  private dateOf(d: Date) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.clock.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  }

  async stats() {
    const today = this.clock.today();
    const [byStatus, [drafts], seats, firstToday] = await Promise.all([
      this.db.select({ status: staff.status, n: count() }).from(staff).groupBy(staff.status),
      this.db.select({ n: count() }).from(staffDrafts),
      this.seats(),
      this.db
        .select({ at: sessions.createdAt, staffId: sessions.subjectId, name: staff.fullName })
        .from(sessions)
        .innerJoin(staff, eq(staff.id, sessions.subjectId))
        .where(and(eq(sessions.subjectType, 'staff'), sql`(${sessions.createdAt} at time zone ${this.clock.timeZone})::date = ${today}`))
        .orderBy(asc(sessions.createdAt)),
    ]);
    const of = (s: string) => byStatus.find((x) => x.status === s)?.n ?? 0;
    return {
      total: of('active') + of('disabled'),
      active: of('active'),
      disabled: of('disabled'),
      drafts: drafts.n,
      seats,
      signedInToday: { count: new Set(firstToday.map((r) => r.staffId)).size, firstAt: iso(firstToday[0]?.at), firstBy: firstToday[0]?.name ?? null },
    };
  }

  async exportCsv(q: Omit<ListQuery, 'page' | 'pageSize'>) {
    const rows = await this.listSelect().where(this.listWhere(q)).orderBy(asc(staff.staffNo));
    return toCsv([['Staff ID', 'Name', 'Username', 'Role', 'Branch', 'Mobile', 'Email', 'Status'], ...rows.map((r) => [r.staffNo, r.fullName, r.username, r.roleName, r.branchName, r.mobile, r.email, r.status])]);
  }

  // ── Profile ────────────────────────────────────────────────────────────────────────────────
  private async findByNo(staffNo: string, tx: DbOrTx = this.db) {
    const [row] = await tx
      .select({ s: staff, roleName: roles.name, branchName: branches.name, manager: { id: manager.id, staffNo: manager.staffNo, fullName: manager.fullName }, creds: staffCredentials })
      .from(staff)
      .innerJoin(roles, eq(roles.code, staff.roleCode))
      .innerJoin(branches, eq(branches.id, staff.branchId))
      .leftJoin(manager, eq(manager.id, staff.reportsToStaffId))
      .leftJoin(staffCredentials, eq(staffCredentials.staffId, staff.id))
      .where(eq(staff.staffNo, staffNo.toUpperCase()))
      .limit(1);
    if (!row) throw Errors.notFound('Staff member');
    return row;
  }

  async profile(staffNo: string, tx: DbOrTx = this.db) {
    const { s, roleName, branchName, manager: m, creds } = await this.findByNo(staffNo, tx);
    const [perms, overrides, [last]] = await Promise.all([
      this.access.permissionsFor(s.id, s.roleCode as RoleCode),
      tx.select({ permissionKey: staffPermissionOverrides.permissionKey, effect: staffPermissionOverrides.effect }).from(staffPermissionOverrides).where(eq(staffPermissionOverrides.staffId, s.id)),
      tx.select({ at: sql<Date | null>`max(${sessions.createdAt})`.mapWith((v) => (v ? new Date(v) : null)) }).from(sessions).where(and(eq(sessions.subjectType, 'staff'), eq(sessions.subjectId, s.id))),
    ]);
    const matrixKeys = new Set(PERMISSION_MODULES.flatMap((mod) => ['view', 'create', 'edit', 'approve'].map((a) => `${mod.key}.${a}`)));
    return {
      id: s.id,
      staffNo: s.staffNo,
      username: s.username,
      fullName: s.fullName,
      fatherName: s.fatherName,
      dateOfBirth: s.dateOfBirth,
      gender: s.gender,
      mobile: s.mobile,
      email: s.email,
      aadhaarMasked: maskAadhaar(s.aadhaarLast4),
      pan: s.panEnc ? this.cipher.decrypt(s.panEnc) : null,
      address: s.address,
      role: { code: s.roleCode, name: roleName },
      branch: { id: s.branchId, name: branchName },
      reportsTo: m?.id ? { id: m.id, staffNo: m.staffNo, fullName: m.fullName } : null,
      joiningDate: s.joiningDate,
      employmentType: s.employmentType,
      status: s.status,
      disabledAt: iso(s.disabledAt),
      disabledReason: s.disabledReason,
      loginHours: s.loginHours ? { value: s.loginHours, label: loginHoursLabel(s.loginHours as LoginHoursPreset) } : null,
      officeNetworkOnly: s.officeNetworkOnly,
      twoStepLogin: true as const,
      counterLabel: s.counterLabel,
      nameOnReceipts: s.nameOnReceipts,
      permissions: matrixFrom(perms),
      capabilities: [...perms].filter((p) => !matrixKeys.has(p)).sort(),
      overrides,
      limitProfile: { suggestedDailyPaise: s.suggestedLimitPaise, maxSinglePaise: s.maxSinglePaise, counts: s.limitCounts ?? null, canRequestMore: s.canRequestMore },
      security: { mustChangePassword: creds?.mustChange ?? false, passwordChangedAt: iso(creds?.changedAt), lockedUntil: iso(creds?.lockedUntil), lastSignInAt: iso(last?.at) },
      createdAt: s.createdAt.toISOString(),
    };
  }

  // ── Create ─────────────────────────────────────────────────────────────────────────────────
  private async checkReferences(tx: DbOrTx, input: { branchId?: string; reportsToStaffId?: string; email?: string }, selfId?: string) {
    const errors: Record<string, string> = {};
    if (input.branchId) {
      const [b] = await tx.select({ id: branches.id }).from(branches).where(and(eq(branches.id, input.branchId), eq(branches.active, true)));
      if (!b) errors.branchId = 'Select the branch';
    }
    if (input.reportsToStaffId) {
      const [m] = await tx
        .select({ id: staff.id })
        .from(staff)
        .where(and(eq(staff.id, input.reportsToStaffId), eq(staff.status, 'active'), inArray(staff.roleCode, ['SUPER_ADMIN', 'BRANCH_MANAGER'])));
      if (!m || m.id === selfId) errors.reportsToStaffId = 'Select who they report to';
    }
    if (Object.keys(errors).length) throw new FieldErrors(errors);
    if (input.email) {
      const [taken] = await tx.select({ id: staff.id }).from(staff).where(and(eq(staff.email, input.email), selfId ? ne(staff.id, selfId) : undefined));
      if (taken) throw new FieldErrors({ email: 'Another staff member already uses this email' }, HttpStatus.CONFLICT);
    }
  }

  private checkAge(dateOfBirth: string | undefined) {
    if (dateOfBirth && ageOn(dateOfBirth, this.clock.today()) < 18) throw new FieldErrors({ dateOfBirth: 'Staff must be at least 18' });
  }

  /** Data Entry posts no cash: no limit, no counted categories, no requests. */
  private limitProfile(role: string, v: { dailyLimitPaise: number; maxSinglePaise: number; limitCounts: LimitCounts; canRequestMore: boolean }) {
    return role === 'DATA_ENTRY'
      ? { suggestedLimitPaise: 0, maxSinglePaise: 0, limitCounts: null, canRequestMore: false }
      : { suggestedLimitPaise: v.dailyLimitPaise, maxSinglePaise: v.maxSinglePaise, limitCounts: v.limitCounts, canRequestMore: v.canRequestMore };
  }

  private async setOverrides(tx: DbOrTx, staffId: string, role: RoleCode, matrix: PermissionMatrix | undefined) {
    await tx.delete(staffPermissionOverrides).where(eq(staffPermissionOverrides.staffId, staffId));
    const list = matrix ? overridesFor(role, matrix) : [];
    if (list.length) await tx.insert(staffPermissionOverrides).values(list.map((o) => ({ ...o, staffId })));
  }

  async create(input: CreateStaffInput, actor: AuthContext, meta: Meta) {
    this.checkAge(input.dateOfBirth);
    const tempPassword = temporaryPassword();
    const passwordHash = await hashPassword(tempPassword);
    const now = this.clock.now();
    const expiresAt = new Date(now.getTime() + this.env.TEMP_PASSWORD_HOURS * 3_600_000);

    const staffNo = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('staff.create'))`); // one staff number at a time
      const seats = await this.seats(tx);
      if (seats.used >= seats.limit) {
        throw new AppError(HttpStatus.CONFLICT, 'SEAT_LIMIT_REACHED', `All ${seats.limit} staff seats are in use. Disable an account or add seats to the plan.`, seats);
      }
      const [taken] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.username, input.username));
      if (taken) throw new FieldErrors({ username: 'This username is already taken' }, HttpStatus.CONFLICT);
      await this.checkReferences(tx, input);

      const no = nextStaffNo((await tx.select({ staffNo: staff.staffNo }).from(staff)).map((r) => r.staffNo));
      const [row] = await tx
        .insert(staff)
        .values({
          staffNo: no,
          username: input.username,
          fullName: input.fullName,
          fatherName: input.fatherName,
          dateOfBirth: input.dateOfBirth,
          gender: input.gender,
          mobile: input.mobile,
          email: input.email,
          aadhaarEnc: this.cipher.encrypt(input.aadhaar),
          aadhaarLast4: input.aadhaar.slice(-4),
          panEnc: input.pan ? this.cipher.encrypt(input.pan) : null,
          address: input.address,
          roleCode: input.role,
          branchId: input.branchId,
          reportsToStaffId: input.reportsToStaffId,
          joiningDate: input.joiningDate,
          employmentType: input.employmentType,
          loginHours: input.loginHours,
          officeNetworkOnly: input.officeNetworkOnly,
          counterLabel: input.counterLabel ?? null,
          createdByStaffId: actor.staff.id,
          ...this.limitProfile(input.role, input),
        })
        .returning();
      await tx.insert(staffCredentials).values({ staffId: row.id, passwordHash, mustChange: true, tempPasswordExpiresAt: expiresAt, changedAt: now });
      await this.setOverrides(tx, row.id, input.role, input.permissions);
      if (input.draftId) await tx.delete(staffDrafts).where(eq(staffDrafts.id, input.draftId));
      await this.audit.record(
        {
          action: 'staff.created',
          module: 'staff',
          actor: this.actor(actor),
          record: { type: 'staff', id: no },
          after: this.auditView({ ...input, documents: undefined, aadhaar: undefined, pan: input.pan ? 'set' : null }),
          request: meta,
        },
        tx,
      );
      if (input.documents) {
        const d = input.documents;
        await this.files.link(tx, { staff_photo: d.photo, staff_aadhaar: d.aadhaar, staff_pan: d.pan }, { type: 'staff', id: row.id, no }, actor);
      }
      return no;
    });

    const emailSent = await this.sendMail(input.email, 'Your JSK staff account', [
      `Hello ${input.fullName},`,
      '',
      `A staff account has been created for you at the society. Username: ${input.username} · Staff ID: ${staffNo}.`,
      `Temporary password: ${tempPassword}`,
      `It works once and expires in ${this.env.TEMP_PASSWORD_HOURS} hours. You will choose your own password after signing in; every sign-in also needs a one-time code sent to this email.`,
    ]);
    return { staff: await this.profile(staffNo), temporaryPassword: tempPassword, sentTo: maskEmail(input.email), emailSent };
  }

  // ── Update ─────────────────────────────────────────────────────────────────────────────────
  async update(staffNo: string, input: UpdateStaffInput, actor: AuthContext, meta: Meta) {
    const before = await this.profile(staffNo);
    if (before.role.code === 'SUPER_ADMIN' && input.role && input.role !== ('SUPER_ADMIN' as string)) {
      throw new AppError(HttpStatus.CONFLICT, 'CANNOT_CHANGE_SUPER_ADMIN_ROLE', 'The super admin’s role cannot be changed.');
    }
    this.checkAge(input.dateOfBirth);
    const role = (input.role ?? before.role.code) as RoleCode;
    const roleChanged = !!input.role && input.role !== before.role.code;
    // A new role without explicit limits starts from that role's default limits (Settings → Daily limit rules).
    const [roleDefault] = roleChanged ? await this.db.select().from(roleDefaultLimits).where(eq(roleDefaultLimits.roleCode, role)) : [];
    const daily = input.dailyLimitPaise ?? roleDefault?.dailyLimitPaise ?? before.limitProfile.suggestedDailyPaise;
    const maxSingle = input.maxSinglePaise ?? roleDefault?.maxSinglePaise ?? before.limitProfile.maxSinglePaise;
    if (role !== 'DATA_ENTRY' && role !== 'SUPER_ADMIN' && (input.dailyLimitPaise !== undefined || input.maxSinglePaise !== undefined || roleChanged)) {
      if (daily <= 0) throw new FieldErrors({ dailyLimitPaise: 'Set a suggested daily limit' });
      if (maxSingle > daily) throw new FieldErrors({ maxSinglePaise: "Can't be more than the daily limit" });
    }

    await this.db.transaction(async (tx) => {
      await this.checkReferences(tx, input, before.id);
      const set: Partial<typeof staff.$inferInsert> = {};
      for (const k of ['fullName', 'fatherName', 'dateOfBirth', 'gender', 'mobile', 'email', 'address', 'branchId', 'reportsToStaffId', 'joiningDate', 'employmentType', 'loginHours', 'officeNetworkOnly', 'counterLabel'] as const) {
        if (input[k] !== undefined) (set as Record<string, unknown>)[k] = input[k];
      }
      if (input.aadhaar) Object.assign(set, { aadhaarEnc: this.cipher.encrypt(input.aadhaar), aadhaarLast4: input.aadhaar.slice(-4) });
      if (input.pan !== undefined) set.panEnc = input.pan ? this.cipher.encrypt(input.pan) : null;
      if (input.role) set.roleCode = input.role;
      if (input.role || input.dailyLimitPaise !== undefined || input.maxSinglePaise !== undefined || input.limitCounts || input.canRequestMore !== undefined) {
        Object.assign(
          set,
          this.limitProfile(role, { dailyLimitPaise: daily, maxSinglePaise: maxSingle, limitCounts: input.limitCounts ?? before.limitProfile.counts ?? DEFAULT_COUNTS, canRequestMore: input.canRequestMore ?? before.limitProfile.canRequestMore }),
        );
      }
      if (Object.keys(set).length) await tx.update(staff).set(set).where(eq(staff.id, before.id));
      if (input.permissions || (input.role && input.role !== before.role.code)) await this.setOverrides(tx, before.id, role, input.permissions);

      const changed = Object.keys(input).filter((k) => k !== 'aadhaar' && k !== 'pan');
      const pick = (o: Record<string, unknown>) => Object.fromEntries(changed.map((k) => [k, k === 'role' ? (o.role as { code: string }).code : k === 'branchId' ? (o.branch as { id: string }).id : o[k]]));
      await this.audit.record(
        {
          action: 'staff.updated',
          module: 'staff',
          actor: this.actor(actor),
          record: { type: 'staff', id: before.staffNo },
          before: { ...pick(before as never), ...(input.aadhaar ? { aadhaar: before.aadhaarMasked } : {}), ...(input.pan !== undefined ? { pan: before.pan ? 'set' : null } : {}) },
          after: { ...pick({ ...before, ...input, role: { code: role }, branch: { id: input.branchId ?? before.branch.id } } as never), ...(input.aadhaar ? { aadhaar: maskAadhaar(input.aadhaar.slice(-4)) } : {}), ...(input.pan !== undefined ? { pan: input.pan ? 'set' : null } : {}) },
          request: meta,
        },
        tx,
      );
    });
    return this.profile(staffNo);
  }

  // ── Disable / enable / reset password ──────────────────────────────────────────────────────
  async disable(staffNo: string, reason: string, actor: AuthContext, meta: Meta) {
    const p = await this.profile(staffNo);
    if (p.role.code === 'SUPER_ADMIN') throw new AppError(HttpStatus.CONFLICT, 'CANNOT_DISABLE_SUPER_ADMIN', 'The super admin account cannot be disabled.');
    if (p.id === actor.staff.id) throw new AppError(HttpStatus.CONFLICT, 'CANNOT_DISABLE_SELF', 'You cannot disable your own account.');
    if (p.status === 'disabled') throw new AppError(HttpStatus.CONFLICT, 'ALREADY_DISABLED', 'This account is already disabled.');
    await this.db.transaction(async (tx) => {
      await tx.update(staff).set({ status: 'disabled', disabledAt: this.clock.now(), disabledReason: reason }).where(eq(staff.id, p.id));
      await this.audit.record({ action: 'staff.disabled', module: 'staff', actor: this.actor(actor), record: { type: 'staff', id: p.staffNo }, before: { status: p.status }, after: { status: 'disabled' }, reason, request: meta }, tx);
    });
    await this.sessions.revokeAllFor({ type: 'staff', id: p.id }, 'staff_disabled');
    return this.profile(staffNo);
  }

  async enable(staffNo: string, actor: AuthContext, meta: Meta) {
    const p = await this.profile(staffNo);
    if (p.status !== 'disabled') throw new AppError(HttpStatus.CONFLICT, 'NOT_DISABLED', 'This account is not disabled.');
    await this.db.transaction(async (tx) => {
      await tx.update(staff).set({ status: 'active', disabledAt: null, disabledReason: null }).where(eq(staff.id, p.id));
      await this.audit.record({ action: 'staff.enabled', module: 'staff', actor: this.actor(actor), record: { type: 'staff', id: p.staffNo }, before: { status: 'disabled' }, after: { status: 'active' }, request: meta }, tx);
    });
    return this.profile(staffNo);
  }

  async resetPassword(staffNo: string, actor: AuthContext, meta: Meta) {
    const p = await this.profile(staffNo);
    if (p.id === actor.staff.id) throw new AppError(HttpStatus.CONFLICT, 'USE_CHANGE_PASSWORD', 'Change your own password from Settings → Security.');
    const tempPassword = temporaryPassword();
    const now = this.clock.now();
    const expiresAt = new Date(now.getTime() + this.env.TEMP_PASSWORD_HOURS * 3_600_000);
    const passwordHash = await hashPassword(tempPassword);
    await this.db.transaction(async (tx) => {
      await tx.update(staffCredentials).set({ passwordHash, mustChange: true, tempPasswordExpiresAt: expiresAt, failedCount: 0, lockedUntil: null, changedAt: now }).where(eq(staffCredentials.staffId, p.id));
      await this.audit.record({ action: 'staff.password_reset', module: 'staff', actor: this.actor(actor), record: { type: 'staff', id: p.staffNo }, request: meta }, tx);
    });
    await this.sessions.revokeAllFor({ type: 'staff', id: p.id }, 'password_reset');
    const emailSent = await this.sendMail(p.email, 'Your JSK password was reset', [
      `Hello ${p.fullName},`,
      '',
      `The super admin reset your password. Temporary password: ${tempPassword}`,
      `It expires in ${this.env.TEMP_PASSWORD_HOURS} hours; you will choose a new password after signing in.`,
    ]);
    return { temporaryPassword: tempPassword, sentTo: maskEmail(p.email), emailSent, expiresAt: expiresAt.toISOString() };
  }

  // ── Profile tabs ───────────────────────────────────────────────────────────────────────────
  async loginActivity(staffNo: string, limit: number) {
    const p = await this.profile(staffNo);
    const rows = await this.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.subjectType, 'staff'), eq(sessions.subjectId, p.id)))
      .orderBy(desc(sessions.createdAt))
      .limit(limit);
    const expiredAt = await this.sessions.expiryChecker();
    return {
      items: rows.map((s) => {
        const ended = s.revokedAt ? null : expiredAt(s);
        return {
          sessionId: s.id,
          startedAt: s.createdAt.toISOString(),
          lastSeenAt: s.lastSeenAt.toISOString(),
          endedAt: s.revokedAt ? s.revokedAt.toISOString() : ended ? ended.toISOString() : null,
          endReason: s.revokedReason ?? (ended ? 'expired' : null),
          active: !s.revokedAt && !ended,
          ip: s.ip,
          device: describeDevice(s.userAgent),
        };
      }),
    };
  }

  async transactions(staffNo: string, date?: string) {
    const p = await this.profile(staffNo);
    const day = date ?? this.clock.today();
    const rows = (
      await this.db.execute(sql`
        select t.id, t.txn_no, t.receipt_no, t.posted_at, t.type, t.mode, t.direction, t.amount_paise, t.status,
               m.member_no, m.full_name, a.product, l.loan_no, l.emi_paise as loan_emi_paise
        from transactions t
          left join members m on m.id = t.member_id
          left join accounts a on a.id = t.account_id
          left join loans l on l.id = t.loan_id
        where t.posted_by_staff_id = ${p.id} and t.business_date = ${day}
        order by t.posted_at desc`)
    ).rows as TxnRow[];
    const done = rows.filter((r) => r.status === 'completed');
    return {
      date: day,
      totals: {
        inPaise: done.filter((r) => r.direction === 'in').reduce((s, r) => s + Number(r.amount_paise), 0),
        outPaise: done.filter((r) => r.direction === 'out').reduce((s, r) => s + Number(r.amount_paise), 0),
        entries: rows.length,
      },
      items: rows.map((r) => ({
        txnNo: r.txn_no,
        at: new Date(r.posted_at).toISOString(),
        member: r.member_no ? { memberNo: r.member_no, name: r.full_name ?? '' } : null,
        typeLabel: counterLabel(r),
        signedAmountPaise: (r.direction === 'out' ? -1 : 1) * Number(r.amount_paise),
        receiptNo: r.receipt_no,
        status: r.status,
        statusLabel: statusLabel(r),
      })),
    };
  }

  // ── Drafts ─────────────────────────────────────────────────────────────────────────────────
  private cleanDraft(data: Record<string, unknown>) {
    const { aadhaar: _a, ...rest } = data; // never keep an Aadhaar number in a draft
    if (JSON.stringify(rest).length > MAX_DRAFT_BYTES) throw new FieldErrors({ data: 'This draft is too large to save' });
    return rest;
  }

  async createDraft(data: Record<string, unknown>, actor: AuthContext) {
    const [d] = await this.db.insert(staffDrafts).values({ data: this.cleanDraft(data), createdByStaffId: actor.staff.id }).returning();
    return { id: d.id, updatedAt: d.updatedAt.toISOString() };
  }

  async listDrafts() {
    const rows = await this.db
      .select({ id: staffDrafts.id, data: staffDrafts.data, updatedAt: staffDrafts.updatedAt, createdBy: staff.fullName })
      .from(staffDrafts)
      .innerJoin(staff, eq(staff.id, staffDrafts.createdByStaffId))
      .orderBy(desc(staffDrafts.updatedAt));
    const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
    return { items: rows.map((r) => ({ id: r.id, fullName: str(r.data.fullName), role: str(r.data.role), updatedAt: r.updatedAt.toISOString(), createdBy: r.createdBy })) };
  }

  async getDraft(id: string) {
    const [d] = await this.db.select().from(staffDrafts).where(eq(staffDrafts.id, id));
    if (!d) throw Errors.notFound('Draft');
    return { id: d.id, data: d.data, updatedAt: d.updatedAt.toISOString() };
  }

  async updateDraft(id: string, data: Record<string, unknown>) {
    const [d] = await this.db.update(staffDrafts).set({ data: this.cleanDraft(data) }).where(eq(staffDrafts.id, id)).returning();
    if (!d) throw Errors.notFound('Draft');
    return { id: d.id, updatedAt: d.updatedAt.toISOString() };
  }

  async deleteDraft(id: string) {
    const [d] = await this.db.delete(staffDrafts).where(eq(staffDrafts.id, id)).returning({ id: staffDrafts.id });
    if (!d) throw Errors.notFound('Draft');
  }

  // ── Helpers ────────────────────────────────────────────────────────────────────────────────
  private actor(a: AuthContext) {
    return { type: 'staff' as const, id: a.staff.id, name: a.staff.fullName, role: a.staff.roleCode };
  }

  /** What goes into the audit log: no identity numbers, no limits noise. */
  private auditView(v: Record<string, unknown>) {
    const { aadhaar: _a, draftId: _d, ...rest } = v;
    return rest;
  }

  private async sendMail(to: string, subject: string, lines: string[]): Promise<boolean> {
    try {
      await this.mailer.send({ to, subject, text: lines.join('\n') });
      return true;
    } catch (e) {
      this.logger.warn(`Could not email ${maskEmail(to)}: ${(e as Error).message}`);
      return false;
    }
  }
}
