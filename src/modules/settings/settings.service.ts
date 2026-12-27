import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { addDays } from '../../common/dates';
import { AppError, Errors, FieldErrors } from '../../common/errors';
import { deepDiff } from '../../common/money';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { ROLE_DEFAULTS, ROLES, type RoleCode } from '../access/permissions';
import { AuditService } from '../audit/audit.service';
import { StaffService } from '../staff/staff.service';
import { LIMIT_ROLES, type UpdateBranchInput, type UpdateLimitRulesInput, type UpdateSocietyInput } from './settings.dto';
import { limitRuleErrors, PREPARE_AT_LABELS, RESET_AT_LABELS, TOP_UP_BY_LABELS, type RoleLimitRow } from './settings-rules';
import {
  branches,
  depositSchemes,
  INACTIVITY_MINUTES,
  LIMIT_RESET_TIMES,
  limitRules,
  loanSchemes,
  roleDefaultLimits,
  societySettings,
  TOP_UP_BY,
  TOP_UP_PREPARE_TIMES,
  WARN_AT_PERCENTS,
  WITHDRAWAL_APPROVAL_ABOVE_PAISE,
  type BranchKind,
} from './settings.schema';

type Meta = { ip?: string | null; userAgent?: string | null; sessionId?: string | null };
type Obj = Record<string, unknown>;

const nothingToUpdate = () => new AppError(HttpStatus.BAD_REQUEST, 'NOTHING_TO_UPDATE', 'Change at least one setting.');
const pick = (o: Obj, keys: string[]) => Object.fromEntries(keys.map((k) => [k, o[k]]));
const definedKeys = (o: Obj) => Object.keys(o).filter((k) => o[k] !== undefined);

/**
 * Settings → Society (profile, rates, fees, member notifications, security, target), Daily limit
 * rules and Branches (PRD §5.33). Super admin only (`settings.society`). Each save is one
 * transaction with one audit entry holding only what changed.
 */
@Injectable()
export class SettingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(StaffService) private readonly staff: StaffService,
  ) {}

  private actor(a: AuthContext) {
    return { type: 'staff' as const, id: a.staff.id, name: a.staff.fullName, role: a.staff.roleCode };
  }

  private async updatedBy(staffId: string | null) {
    if (!staffId) return null;
    return (await this.staff.briefs([staffId])).get(staffId) ?? null;
  }

  // ── Society ────────────────────────────────────────────────────────────────────────────────
  private async societyState(tx: DbOrTx = this.db) {
    const [[row], loans, deposits] = await Promise.all([
      tx.select().from(societySettings).limit(1),
      tx.select({ code: loanSchemes.code, name: loanSchemes.name, rateBp: loanSchemes.rateBp, maxAmountPaise: loanSchemes.maxAmountPaise }).from(loanSchemes).where(eq(loanSchemes.active, true)).orderBy(asc(loanSchemes.sortOrder), asc(loanSchemes.name)),
      tx.select({ code: depositSchemes.code, name: depositSchemes.name, product: depositSchemes.product, rateBp: depositSchemes.rateBp }).from(depositSchemes).where(eq(depositSchemes.active, true)).orderBy(asc(depositSchemes.sortOrder), asc(depositSchemes.name)),
    ]);
    if (!row) throw Errors.notFound('Society settings');
    return {
      row,
      profile: { registeredName: row.registeredName, registrationNo: row.registrationNo, headOffice: row.headOffice, officePhone: row.officePhone, officeEmail: row.officeEmail, address: row.address },
      loanSchemes: loans,
      depositSchemes: deposits,
      fees: {
        registrationFeePaise: row.registrationFeePaise,
        monthlyDepositPaise: row.monthlyDepositPaise,
        firstCompulsoryDepositPaise: row.firstCompulsoryDepositPaise,
        passbookFeePaise: row.passbookFeePaise,
        loanProcessingFeeBp: row.loanProcessingFeeBp,
        loanProcessingMinPaise: row.loanProcessingMinPaise,
        lateFeeBp: row.lateFeeBp,
        lateFeeGraceDays: row.lateFeeGraceDays,
      },
      memberNotifications: {
        smsAfterTransaction: row.smsAfterTransaction,
        emiReminder: row.emiReminder,
        emiReminderDaysBefore: row.emiReminderDaysBefore,
        guarantorAlert: row.guarantorAlert,
        guarantorAlertDaysOverdue: row.guarantorAlertDaysOverdue,
        branchCashSummary: row.branchCashSummary,
        branchCashSummaryAt: row.branchCashSummaryAt,
      },
      security: { inactivityMinutes: row.inactivityMinutes, withdrawalApprovalAbovePaise: row.withdrawalApprovalAbovePaise, otpEveryLogin: true as const },
      targets: { collectionTargetBp: row.collectionTargetBp },
    };
  }

  async society() {
    const { row, ...state } = await this.societyState();
    return {
      ...state,
      options: { inactivityMinutes: [...INACTIVITY_MINUTES], withdrawalApprovalAbovePaise: [...WITHDRAWAL_APPROVAL_ABOVE_PAISE] },
      updatedAt: row.updatedAt.toISOString(),
      updatedBy: await this.updatedBy(row.updatedByStaffId),
    };
  }

  async updateSociety(input: UpdateSocietyInput, actor: AuthContext, meta: Meta) {
    if (!definedKeys(input).length) throw nothingToUpdate();
    await this.db.transaction(async (tx) => {
      const before = await this.societyState(tx);

      // Rates: the codes must exist (checked before anything is written).
      const errors: Record<string, string> = {};
      input.loanSchemes?.forEach((s, i) => {
        if (!before.loanSchemes.some((x) => x.code === s.code)) errors[`loanSchemes.${i}.code`] = 'Unknown scheme';
      });
      input.depositSchemes?.forEach((s, i) => {
        if (!before.depositSchemes.some((x) => x.code === s.code)) errors[`depositSchemes.${i}.code`] = 'Unknown scheme';
      });
      if (Object.keys(errors).length) throw new FieldErrors(errors);

      const b: Obj = {};
      const a: Obj = {};
      const note = (key: string, d: { before: Obj; after: Obj }) => {
        if (Object.keys(d.after).length) {
          b[key] = d.before;
          a[key] = d.after;
        }
      };
      const { otpEveryLogin: _always, ...security } = input.security ?? {};
      const sections = { profile: input.profile, fees: input.fees, memberNotifications: input.memberNotifications, security: input.security && security, targets: input.targets };
      for (const [key, value] of Object.entries(sections)) {
        if (value) note(key, deepDiff(before[key as keyof typeof sections] as Obj, value as Obj));
      }
      const byCode = <T extends { code: string }>(list: T[]) => Object.fromEntries(list.map(({ code, ...rest }) => [code, rest]));
      if (input.loanSchemes) {
        const after = byCode(input.loanSchemes.map((s) => Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) as { code: string }));
        const current = Object.fromEntries(Object.entries(after).map(([code, fields]) => [code, pick(byCode(before.loanSchemes)[code], Object.keys(fields))]));
        note('loanSchemes', deepDiff(current, after));
      }
      if (input.depositSchemes) {
        const after = byCode(input.depositSchemes);
        const current = Object.fromEntries(Object.entries(after).map(([code, fields]) => [code, pick(byCode(before.depositSchemes)[code], Object.keys(fields))]));
        note('depositSchemes', deepDiff(current, after));
      }
      if (!Object.keys(a).length) return; // same values saved again: nothing to write or audit

      const now = this.clock.now();
      const flat = Object.assign({}, a.profile, a.fees, a.memberNotifications, a.security, a.targets) as Partial<typeof societySettings.$inferInsert>;
      await tx.update(societySettings).set({ ...flat, updatedByStaffId: actor.staff.id, updatedAt: now }).where(eq(societySettings.id, 1));
      for (const [code, fields] of Object.entries((a.loanSchemes ?? {}) as Record<string, Obj>)) {
        await tx.update(loanSchemes).set({ ...fields, updatedAt: now }).where(eq(loanSchemes.code, code));
      }
      for (const [code, fields] of Object.entries((a.depositSchemes ?? {}) as Record<string, Obj>)) {
        await tx.update(depositSchemes).set({ ...fields, updatedAt: now }).where(eq(depositSchemes.code, code));
      }
      await this.audit.record({ action: 'settings.society.updated', module: 'settings', actor: this.actor(actor), record: { type: 'society_settings', id: '1' }, before: b, after: a, request: meta }, tx);
    });
    return this.society();
  }

  // ── Daily limit rules ──────────────────────────────────────────────────────────────────────
  private async limitState(tx: DbOrTx = this.db) {
    const [[rules], defaults] = await Promise.all([tx.select().from(limitRules).limit(1), tx.select().from(roleDefaultLimits)]);
    if (!rules) throw Errors.notFound('Daily limit rules');
    const rows: RoleLimitRow[] = LIMIT_ROLES.map((role) => {
      const d = defaults.find((x) => x.roleCode === role);
      return {
        role,
        name: ROLES.find((r) => r.code === role)!.name,
        handlesCash: ROLE_DEFAULTS[role as RoleCode].includes('cash.post'),
        dailyLimitPaise: d?.dailyLimitPaise ?? 0,
        maxSinglePaise: d?.maxSinglePaise ?? 0,
        index: null,
      };
    });
    return { rules, rows };
  }

  async limitRules() {
    const [{ rules, rows }, active] = await Promise.all([this.limitState(), this.staff.activeCountByRole()]);
    const { id: _id, updatedByStaffId, updatedAt, ...values } = rules;
    return {
      ...values,
      roleDefaults: rows.map((r) => ({ role: { code: r.role, name: r.name }, activeStaff: active[r.role] ?? 0, handlesCash: r.handlesCash, dailyLimitPaise: r.dailyLimitPaise, maxSinglePaise: r.maxSinglePaise })),
      options: {
        resetAt: LIMIT_RESET_TIMES.map((value) => ({ value, label: RESET_AT_LABELS[value] })),
        prepareAt: TOP_UP_PREPARE_TIMES.map((value) => ({ value, label: PREPARE_AT_LABELS[value] })),
        warnAtPercent: [...WARN_AT_PERCENTS],
        topUpBy: TOP_UP_BY.map((value) => ({ value, label: TOP_UP_BY_LABELS[value] })),
      },
      appliesFrom: addDays(this.clock.today(), 1),
      updatedAt: updatedAt.toISOString(),
      updatedBy: await this.updatedBy(updatedByStaffId),
    };
  }

  async updateLimitRules(input: UpdateLimitRulesInput, actor: AuthContext, meta: Meta) {
    if (!definedKeys(input).length) throw nothingToUpdate();
    await this.db.transaction(async (tx) => {
      const { rules, rows } = await this.limitState(tx);
      const { roleDefaults: roleInput, counts: countsInput, ...simple } = input;

      // Merge the request into the current rules, then check the limits against each other.
      const merged = rows.map((r) => {
        const i = roleInput?.findIndex((x) => x.role === r.role) ?? -1;
        return i >= 0 ? { ...r, dailyLimitPaise: roleInput![i].dailyLimitPaise, maxSinglePaise: roleInput![i].maxSinglePaise, index: i } : r;
      });
      const errors = limitRuleErrors(simple.maxTopUpPaise ?? rules.maxTopUpPaise, merged);
      if (Object.keys(errors).length) throw new FieldErrors(errors);

      const current = { ...pick(rules, definedKeys(simple)), ...(countsInput ? { counts: rules.counts } : {}) } as Obj;
      const next = { ...Object.fromEntries(Object.entries(simple).filter(([, v]) => v !== undefined)), ...(countsInput ? { counts: { ...rules.counts, ...countsInput } } : {}) } as Obj;
      const ruleDiff = deepDiff(current, next);
      const roleBefore = Object.fromEntries(merged.filter((r) => r.index !== null).map((r) => [r.role, pick(rows.find((x) => x.role === r.role)!, ['dailyLimitPaise', 'maxSinglePaise'])]));
      const roleAfter = Object.fromEntries(merged.filter((r) => r.index !== null).map((r) => [r.role, pick(r, ['dailyLimitPaise', 'maxSinglePaise'])]));
      const roleDiff = deepDiff(roleBefore, roleAfter);
      if (!Object.keys(ruleDiff.after).length && !Object.keys(roleDiff.after).length) return;

      const now = this.clock.now();
      await tx
        .update(limitRules)
        .set({ ...(next as Partial<typeof limitRules.$inferInsert>), updatedByStaffId: actor.staff.id, updatedAt: now })
        .where(eq(limitRules.id, 1));
      for (const [roleCode, v] of Object.entries(roleDiff.after)) {
        const row = merged.find((r) => r.role === roleCode)!;
        await tx
          .insert(roleDefaultLimits)
          .values({ roleCode, dailyLimitPaise: row.dailyLimitPaise, maxSinglePaise: row.maxSinglePaise })
          .onConflictDoUpdate({ target: roleDefaultLimits.roleCode, set: v as Obj });
      }
      const before = { ...ruleDiff.before, ...(Object.keys(roleDiff.before).length ? { roleDefaults: roleDiff.before } : {}) };
      const after = { ...ruleDiff.after, ...(Object.keys(roleDiff.after).length ? { roleDefaults: roleDiff.after } : {}) };
      await this.audit.record({ action: 'settings.limit_rules.updated', module: 'settings', actor: this.actor(actor), record: { type: 'limit_rules', id: '1' }, before, after, request: meta }, tx);
    });
    return this.limitRules();
  }

  // ── Branches ───────────────────────────────────────────────────────────────────────────────
  async branches() {
    const [rows, counts] = await Promise.all([this.db.select().from(branches).orderBy(asc(branches.sortOrder), asc(branches.name)), this.staff.countByBranch()]);
    return { branches: rows.map((b) => this.branchView(b, counts[b.id] ?? 0)) };
  }

  private branchView(b: typeof branches.$inferSelect, staffCount: number) {
    return { id: b.id, code: b.code, name: b.name, kind: b.kind, address: b.address, active: b.active, staffCount };
  }

  private async checkBranchName(tx: DbOrTx, name: string, exceptId?: string) {
    const [clash] = await tx
      .select({ id: branches.id })
      .from(branches)
      .where(and(sql`lower(${branches.name}) = lower(${name})`, exceptId ? ne(branches.id, exceptId) : undefined))
      .limit(1);
    if (clash) throw new FieldErrors({ name: 'A branch with this name already exists' }, HttpStatus.CONFLICT);
  }

  async createBranch(input: { code: string; name: string; kind: BranchKind; address?: string | null }, actor: AuthContext, meta: Meta) {
    const created = await this.db.transaction(async (tx) => {
      const [taken] = await tx.select({ id: branches.id }).from(branches).where(eq(branches.code, input.code)).limit(1);
      if (taken) throw new FieldErrors({ code: 'This code is already used' }, HttpStatus.CONFLICT);
      await this.checkBranchName(tx, input.name);
      const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${branches.sortOrder}), -1) + 1`.mapWith(Number) }).from(branches);
      const now = this.clock.now();
      const [row] = await tx
        .insert(branches)
        .values({ code: input.code, name: input.name, kind: input.kind, address: input.address ?? null, sortOrder: next, createdAt: now, updatedAt: now })
        .returning();
      await this.audit.record(
        { action: 'settings.branch.created', module: 'settings', actor: this.actor(actor), record: { type: 'branch', id: row.code }, after: { code: row.code, name: row.name, kind: row.kind, address: row.address }, request: meta },
        tx,
      );
      return row;
    });
    return this.branchView(created, 0);
  }

  async updateBranch(id: string, input: UpdateBranchInput, actor: AuthContext, meta: Meta) {
    const [current] = await this.db.select().from(branches).where(eq(branches.id, id)).limit(1);
    if (!current) throw Errors.notFound('Branch');
    if (!definedKeys(input).length) throw nothingToUpdate();
    await this.db.transaction(async (tx) => {
      if (input.name !== undefined) await this.checkBranchName(tx, input.name, id);
      if (input.active === false && current.active) {
        const people = (await this.staff.countByBranch(tx))[id] ?? 0;
        if (people > 0) {
          throw new AppError(HttpStatus.CONFLICT, 'BRANCH_HAS_STAFF', `Move the ${people} staff ${people === 1 ? 'member' : 'members'} at ${current.name} to another branch first.`, { staffCount: people });
        }
      }
      const d = deepDiff(current as unknown as Obj, Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)));
      if (!Object.keys(d.after).length) return;
      await tx.update(branches).set({ ...(d.after as Partial<typeof branches.$inferInsert>), updatedAt: this.clock.now() }).where(eq(branches.id, id));
      await this.audit.record({ action: 'settings.branch.updated', module: 'settings', actor: this.actor(actor), record: { type: 'branch', id: current.code }, before: d.before, after: d.after, request: meta }, tx);
    });
    const [row] = await this.db.select().from(branches).where(eq(branches.id, id));
    return this.branchView(row, (await this.staff.countByBranch())[id] ?? 0);
  }
}
