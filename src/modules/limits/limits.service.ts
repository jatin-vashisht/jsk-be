import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, asc, between, eq, inArray, lt, max, sql } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { addDays } from '../../common/dates';
import { AppError, Errors, FieldErrors } from '../../common/errors';
import { rupees } from '../../common/money';
import { DB, type Db } from '../../db/db.module';
import { AccessService } from '../access/access.service';
import { ROLES, type RoleCode } from '../access/permissions';
import { ApprovalsService } from '../approvals/approvals.service';
import { AuditService } from '../audit/audit.service';
import { Notify } from '../notifications/notify';
import { transactions } from '../cash/cash.schema';
import { SocietyPolicy } from '../settings/society-policy';
import { branches } from '../settings/settings.schema';
import { staff } from '../staff/staff.schema';
import { counted, limitKind, limitStatus, parseTopUpBatch, topUpBatchId, type LimitKind, type TopUpItem } from './limits-rules';
import { limitRequests, limitTopUps, staffDailyLimits } from './limits.schema';

type Meta = { ip?: string | null; userAgent?: string | null; sessionId?: string | null };
type StaffRow = { id: string; staffNo: string; fullName: string; roleCode: RoleCode; branchId: string; branchName: string; status: string; maxSinglePaise: number; suggestedLimitPaise: number; canRequestMore: boolean };
type LimitRow = typeof staffDailyLimits.$inferSelect;

const ROLE_NAME = Object.fromEntries(ROLES.map((r) => [r.code, r.name]));
const left = (r: { limitPaise: number; usedPaise: number }) => Math.max(0, r.limitPaise - r.usedPaise);

/**
 * Daily work limits (PRD §5.32, §6.6): the super admin's Daily Top-up screen, top-ups with an
 * approval code bound to the batch, extra-limit requests, history, and each person's own limit.
 * Using the limit happens in the PostingService (LimitUsage), inside each posting.
 */
@Injectable()
export class LimitsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(Notify) private readonly notify: Notify,
  ) {}

  onModuleInit() {
    this.approvals.register('limits.topup', {
      permission: (auth) => this.mayTopUp(auth),
      describe: async (recordId) => {
        const items = parseTopUpBatch(recordId);
        if (!items) throw new FieldErrors({ recordId: 'Not a top-up: use "STF-004=5000000;STF-009=2500000"' });
        const names = await this.db.select({ staffNo: staff.staffNo, fullName: staff.fullName }).from(staff).where(inArray(staff.staffNo, items.map((i) => i.staffNo)));
        const name = (no: string) => names.find((n) => n.staffNo === no)?.fullName ?? no;
        const total = items.reduce((s, i) => s + i.amountPaise, 0);
        const text = `Top up ${items.length} staff · ${rupees(total)}: ${items.map((i) => `${name(i.staffNo)} +${rupees(i.amountPaise)}`).join(', ')}`;
        return { recordId: topUpBatchId(items), amountPaise: total, text };
      },
    });
  }

  /** The super admin (limits.topup), or a branch manager when Settings → Daily limit rules allow it. */
  private async mayTopUp(auth: AuthContext) {
    if (auth.permissions.has('limits.topup')) return true;
    return auth.staff.roleCode === 'BRANCH_MANAGER' && (await this.policy.limitRules()).topUpBy === 'superadmin_and_bm';
  }

  private async assertMayTopUp(auth: AuthContext) {
    if (!(await this.mayTopUp(auth))) throw Errors.forbidden();
    return { branchOnly: !auth.permissions.has('limits.topup') };
  }

  private staffSelect() {
    return this.db
      .select({
        id: staff.id,
        staffNo: staff.staffNo,
        fullName: staff.fullName,
        roleCode: staff.roleCode,
        branchId: staff.branchId,
        branchName: branches.name,
        status: staff.status,
        maxSinglePaise: staff.maxSinglePaise,
        suggestedLimitPaise: staff.suggestedLimitPaise,
        canRequestMore: staff.canRequestMore,
      })
      .from(staff)
      .innerJoin(branches, eq(branches.id, staff.branchId));
  }

  /** Can this person have a limit at all: not the super admin (no limit), and allowed to post cash. */
  private async hasLimit(s: { id: string; roleCode: RoleCode }) {
    return s.roleCode !== 'SUPER_ADMIN' && (await this.access.permissionsFor(s.id, s.roleCode)).has('cash.post');
  }

  /** Active staff who post cash under a limit (everyone, or one branch without its manager). */
  private async cashStaff(branchOnly: AuthContext | null): Promise<StaffRow[]> {
    const rows = (await this.staffSelect().where(eq(staff.status, 'active')).orderBy(sql`length(${staff.staffNo})`, asc(staff.staffNo))) as StaffRow[];
    const keep = await Promise.all(rows.map((r) => this.hasLimit(r)));
    return rows.filter((r, i) => keep[i] && (!branchOnly || (r.branchId === branchOnly.staff.branchId && r.id !== branchOnly.staff.id)));
  }

  private async rowsFor(staffIds: string[], date: string) {
    if (!staffIds.length) return new Map<string, LimitRow>();
    const rows = await this.db.select().from(staffDailyLimits).where(and(inArray(staffDailyLimits.staffId, staffIds), eq(staffDailyLimits.businessDate, date)));
    return new Map(rows.map((r) => [r.staffId, r]));
  }

  private requestView(r: typeof limitRequests.$inferSelect) {
    return { id: r.id, amountPaise: r.amountPaise, message: r.message, status: r.status, at: r.createdAt.toISOString() };
  }

  // ── Daily Top-up screen ──────────────────────────────────────────────────────────────────────
  async today(auth: AuthContext) {
    const { branchOnly } = await this.assertMayTopUp(auth);
    const rules = await this.policy.limitRules();
    const date = this.clock.today();
    const people = await this.cashStaff(branchOnly ? auth : null);
    const ids = people.map((p) => p.id);
    const [[prev]] = await Promise.all([this.db.select({ d: max(staffDailyLimits.businessDate) }).from(staffDailyLimits).where(lt(staffDailyLimits.businessDate, date))]);
    const [todayRows, yRows, topUps, requests] = await Promise.all([
      this.rowsFor(ids, date),
      prev.d ? this.rowsFor(ids, prev.d) : Promise.resolve(new Map<string, LimitRow>()),
      ids.length
        ? this.db
            .select({ t: limitTopUps, by: staff.fullName })
            .from(limitTopUps)
            .innerJoin(staff, eq(staff.id, limitTopUps.byStaffId))
            .where(and(eq(limitTopUps.businessDate, date), inArray(limitTopUps.staffId, ids)))
        : Promise.resolve([]),
      ids.length ? this.db.select().from(limitRequests).where(and(eq(limitRequests.businessDate, date), inArray(limitRequests.staffId, ids))) : Promise.resolve([]),
    ]);
    const person = (id: string) => {
      const p = people.find((x) => x.id === id)!;
      return { staffNo: p.staffNo, fullName: p.fullName, role: ROLE_NAME[p.roleCode], branch: p.branchName };
    };
    const pending = requests.filter((r) => r.status === 'pending').sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const sum = (m: Map<string, LimitRow>, f: (r: LimitRow) => number) => [...m.values()].reduce((s, r) => s + f(r), 0);
    return {
      date,
      rules: {
        enforce: rules.enforce,
        resetAt: rules.resetAt,
        maxTopUpPaise: rules.maxTopUpPaise,
        requireOtp: rules.requireOtp,
        allowRequests: rules.allowRequests,
        warnAtPercent: rules.warnAtPercent,
        topUpBy: rules.topUpBy,
        bmTopUpCapPaise: rules.bmTopUpCapPaise,
      },
      totals: {
        allottedPaise: sum(todayRows, (r) => r.limitPaise),
        staff: [...todayRows.values()].filter((r) => r.limitPaise > 0).length,
        topUps: topUps.length,
        usedPaise: sum(todayRows, (r) => r.usedPaise),
        leftPaise: sum(todayRows, left),
        pending: { count: pending.length, paise: pending.reduce((s, r) => s + r.amountPaise, 0), oldestAt: pending[0]?.createdAt.toISOString() ?? null },
      },
      yesterday: { date: prev.d, allottedPaise: sum(yRows, (r) => r.limitPaise), usedPaise: sum(yRows, (r) => r.usedPaise) },
      staff: people.map((p) => {
        const r = todayRows.get(p.id) ?? { limitPaise: 0, usedPaise: 0 };
        const y = yRows.get(p.id);
        const req = pending.find((x) => x.staffId === p.id);
        return {
          ...person(p.id),
          status: limitStatus(r, rules.warnAtPercent),
          yesterday: y ? { limitPaise: y.limitPaise, usedPaise: y.usedPaise } : null,
          today: { limitPaise: r.limitPaise, usedPaise: r.usedPaise, leftPaise: left(r), topUps: topUps.filter((x) => x.t.staffId === p.id).length },
          maxSinglePaise: p.maxSinglePaise || null,
          suggestedLimitPaise: p.suggestedLimitPaise,
          pendingRequest: req ? { id: req.id, amountPaise: req.amountPaise } : null,
        };
      }),
      requests: pending.map((r) => {
        const row = todayRows.get(r.staffId) ?? { limitPaise: 0, usedPaise: 0 };
        return { ...this.requestView(r), staff: person(r.staffId), limitPaise: row.limitPaise, usedPaise: row.usedPaise };
      }),
      log: [
        ...topUps.map(({ t, by }) => ({ kind: 'topup' as const, id: t.id, at: t.createdAt.toISOString(), staff: person(t.staffId), amountPaise: t.amountPaise, reason: t.reason, source: t.source, by, otpVerified: t.otpVerified })),
        ...requests.map((r) => ({ kind: 'request' as const, id: r.id, at: r.createdAt.toISOString(), staff: person(r.staffId), amountPaise: r.amountPaise, message: r.message, status: r.status, note: r.decisionNote })),
      ].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)),
    };
  }

  // ── Top-ups ──────────────────────────────────────────────────────────────────────────────────
  async topUp(
    input: { items: TopUpItem[]; reason: string; source?: 'manual' | 'copy_yesterday'; requestId?: string; challengeId?: string; otp?: string },
    auth: AuthContext,
    meta: Meta,
  ) {
    const { branchOnly } = await this.assertMayTopUp(auth);
    const rules = await this.policy.limitRules();
    const date = this.clock.today();
    const items = input.items.map((i) => ({ staffNo: i.staffNo.toUpperCase(), amountPaise: i.amountPaise }));
    const found = (await this.staffSelect().where(inArray(staff.staffNo, items.map((i) => i.staffNo)))) as StaffRow[];
    const current = await this.rowsFor(found.map((f) => f.id), date);

    const errors: Record<string, string> = {};
    const targets: StaffRow[] = [];
    for (const [i, item] of items.entries()) {
      const s = found.find((f) => f.staffNo === item.staffNo);
      const at = `items.${i}.staffNo`;
      if (!s) errors[at] = `No staff member ${item.staffNo}`;
      else if (items.findIndex((x) => x.staffNo === item.staffNo) !== i) errors[at] = `${s.fullName} is in the list twice`;
      else if (s.status !== 'active') errors[at] = `${s.fullName}'s account is disabled`;
      else if (s.roleCode === 'SUPER_ADMIN') errors[at] = `${s.fullName} has no daily limit`;
      else if (!(await this.hasLimit(s))) errors[at] = `${s.fullName} can't post cash entries`;
      else if (branchOnly && s.id === auth.staff.id) errors[at] = "You can't top up your own limit";
      else if (branchOnly && s.branchId !== auth.staff.branchId) errors[at] = `${s.fullName} is not in your branch`;
      else {
        const now = current.get(s.id)?.limitPaise ?? 0;
        if (now + item.amountPaise > rules.maxTopUpPaise) {
          errors[`items.${i}.amountPaise`] = `${s.fullName} would go above the ${rupees(rules.maxTopUpPaise)} daily maximum (add up to ${rupees(Math.max(0, rules.maxTopUpPaise - now))})`;
        }
        targets.push(s);
      }
    }
    let request: typeof limitRequests.$inferSelect | undefined;
    if (input.requestId) {
      [request] = await this.db.select().from(limitRequests).where(eq(limitRequests.id, input.requestId));
      if (!request) errors.requestId = 'Unknown request';
      else if (request.status !== 'pending') throw new AppError(HttpStatus.CONFLICT, 'REQUEST_DECIDED', 'That request was already decided.');
      else if (!targets.some((s) => s.id === request!.staffId)) errors.requestId = 'That request is for someone else';
    }
    if (Object.keys(errors).length) throw new FieldErrors(errors);

    const total = items.reduce((s, i) => s + i.amountPaise, 0);
    if (branchOnly) {
      const [given] = await this.db
        .select({ paise: sql<string>`coalesce(sum(${limitTopUps.amountPaise}), 0)` })
        .from(limitTopUps)
        .where(and(eq(limitTopUps.byStaffId, auth.staff.id), eq(limitTopUps.businessDate, date)));
      const capLeft = rules.bmTopUpCapPaise - Number(given.paise);
      if (total > capLeft) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'TOPUP_CAP', `Branch managers can top up ${rupees(rules.bmTopUpCapPaise)} a day in all; ${rupees(Math.max(0, capLeft))} is left for today.`);
      }
    }
    if (rules.requireOtp) {
      if (!input.challengeId || !input.otp) throw new AppError(HttpStatus.BAD_REQUEST, 'APPROVAL_REQUIRED', 'Top-ups need your approval code.');
      await this.approvals.confirm(input.challengeId, input.otp, { action: 'limits.topup', recordId: topUpBatchId(items), amountPaise: total }, auth);
    }

    const now = this.clock.now();
    const done = await this.db.transaction(async (tx) => {
      const out = [];
      for (const item of items) {
        const s = targets.find((x) => x.staffNo === item.staffNo)!;
        const [row] = await tx
          .insert(staffDailyLimits)
          .values({ staffId: s.id, businessDate: date, limitPaise: item.amountPaise })
          .onConflictDoUpdate({ target: [staffDailyLimits.staffId, staffDailyLimits.businessDate], set: { limitPaise: sql`${staffDailyLimits.limitPaise} + ${item.amountPaise}` } })
          .returning();
        const forRequest = request?.staffId === s.id;
        await tx.insert(limitTopUps).values({
          staffId: s.id,
          businessDate: date,
          amountPaise: item.amountPaise,
          reason: input.reason,
          source: forRequest ? 'request' : (input.source ?? 'manual'),
          requestId: forRequest ? request!.id : null,
          byStaffId: auth.staff.id,
          otpVerified: rules.requireOtp,
          createdAt: now,
        });
        await this.audit.record(
          {
            action: 'limits.topped_up',
            module: 'limits',
            actor: { type: 'staff', id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleName },
            record: { type: 'staff', id: s.staffNo },
            otpVerified: rules.requireOtp,
            reason: input.reason,
            after: { amountPaise: item.amountPaise, limitPaise: row.limitPaise, date },
            request: meta,
          },
          tx,
        );
        await this.notify.emit(
          tx,
          forRequest
            ? { type: 'limit.decided', requestId: request!.id, staffId: s.id, approved: true, amountPaise: item.amountPaise, byName: auth.staff.fullName }
            : { type: 'limit.topped_up', staffId: s.id, amountPaise: item.amountPaise, byName: auth.staff.fullName, reason: input.reason || null },
        );
        out.push({ staffNo: s.staffNo, fullName: s.fullName, addedPaise: item.amountPaise, limitPaise: row.limitPaise, usedPaise: row.usedPaise, leftPaise: left(row) });
      }
      if (request) {
        await tx.update(limitRequests).set({ status: 'approved', decidedByStaffId: auth.staff.id, decidedAt: now }).where(eq(limitRequests.id, request.id));
      }
      return out;
    });
    return { date, totalPaise: total, items: done };
  }

  // ── Requests ────────────────────────────────────────────────────────────────────────────────
  async request(input: { amountPaise: number; message: string }, auth: AuthContext, meta: Meta) {
    if (auth.staff.roleCode === 'SUPER_ADMIN' || !auth.permissions.has('cash.post')) throw Errors.forbidden("You don't have a daily limit.");
    const rules = await this.policy.limitRules();
    if (!rules.allowRequests) throw Errors.forbidden('Extra-limit requests are switched off. Ask the super admin.');
    const [me] = await this.db.select({ canRequestMore: staff.canRequestMore }).from(staff).where(eq(staff.id, auth.staff.id));
    if (!me.canRequestMore) throw Errors.forbidden("You can't request extra limit. Ask the super admin.");
    if (input.amountPaise > rules.maxTopUpPaise) throw new FieldErrors({ amountPaise: `The daily maximum is ${rupees(rules.maxTopUpPaise)}` });
    const date = this.clock.today();
    // One waiting request per person per day (a unique index, so two at the same moment can't both get in).
    const row = await this.db.transaction(async (tx) => {
      const [r] = await tx
        .insert(limitRequests)
        .values({ staffId: auth.staff.id, businessDate: date, amountPaise: input.amountPaise, message: input.message, createdAt: this.clock.now() })
        .onConflictDoNothing()
        .returning();
      if (!r) return undefined;
      await this.audit.record(
        {
          action: 'limits.requested',
          module: 'limits',
          actor: { type: 'staff', id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleName },
          record: { type: 'staff', id: auth.staff.staffNo },
          reason: input.message,
          after: { amountPaise: input.amountPaise },
          request: meta,
        },
        tx,
      );
      await this.notify.emit(tx, { type: 'limit.requested', requestId: r.id, staffId: auth.staff.id, staffName: auth.staff.fullName, amountPaise: input.amountPaise, message: input.message });
      return r;
    });
    if (!row) {
      const [open] = await this.db.select().from(limitRequests).where(and(eq(limitRequests.staffId, auth.staff.id), eq(limitRequests.businessDate, date), eq(limitRequests.status, 'pending')));
      throw new AppError(HttpStatus.CONFLICT, 'REQUEST_PENDING', `You already have a request waiting (${rupees(open.amountPaise)}).`);
    }
    return this.requestView(row);
  }

  async decline(id: string, note: string | undefined, auth: AuthContext, meta: Meta) {
    const { branchOnly } = await this.assertMayTopUp(auth);
    const [r] = await this.db
      .select({ req: limitRequests, staffNo: staff.staffNo, branchId: staff.branchId })
      .from(limitRequests)
      .innerJoin(staff, eq(staff.id, limitRequests.staffId))
      .where(eq(limitRequests.id, id));
    if (!r || (branchOnly && r.branchId !== auth.staff.branchId)) throw Errors.notFound('Request');
    if (r.req.status !== 'pending') throw new AppError(HttpStatus.CONFLICT, 'REQUEST_DECIDED', 'That request was already decided.');
    await this.db.transaction(async (tx) => {
      await tx.update(limitRequests).set({ status: 'declined', decidedByStaffId: auth.staff.id, decidedAt: this.clock.now(), decisionNote: note || null }).where(eq(limitRequests.id, id));
      await this.audit.record(
        {
          action: 'limits.request_declined',
          module: 'limits',
          actor: { type: 'staff', id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleName },
          record: { type: 'staff', id: r.staffNo },
          reason: note || null,
          after: { amountPaise: r.req.amountPaise },
          request: meta,
        },
        tx,
      );
      await this.notify.emit(tx, { type: 'limit.decided', requestId: id, staffId: r.req.staffId, approved: false, amountPaise: r.req.amountPaise, byName: auth.staff.fullName });
    });
    return { id, status: 'declined' as const };
  }

  // ── Your own limit, history ──────────────────────────────────────────────────────────────────
  /** The signed-in person's limit today: Record payment, the cashier dashboard, "Request more limit". */
  async mine(auth: AuthContext) {
    const date = this.clock.today();
    const rules = await this.policy.limitRules();
    const hasLimit = auth.staff.roleCode !== 'SUPER_ADMIN' && auth.permissions.has('cash.post');
    const [[me], [row], [request], entries] = await Promise.all([
      this.db.select({ maxSingle: staff.maxSinglePaise, counts: staff.limitCounts, canRequestMore: staff.canRequestMore }).from(staff).where(eq(staff.id, auth.staff.id)),
      this.db.select().from(staffDailyLimits).where(and(eq(staffDailyLimits.staffId, auth.staff.id), eq(staffDailyLimits.businessDate, date))),
      this.db.select().from(limitRequests).where(and(eq(limitRequests.staffId, auth.staff.id), eq(limitRequests.businessDate, date), eq(limitRequests.status, 'pending'))),
      this.db
        .select({ type: transactions.type, mode: transactions.mode, amount: transactions.amountPaise })
        .from(transactions)
        .where(and(eq(transactions.postedByStaffId, auth.staff.id), eq(transactions.businessDate, date), eq(transactions.status, 'completed'), inArray(transactions.mode, ['cash', 'transfer']))),
    ]);
    const r = row ?? { limitPaise: 0, usedPaise: 0 };
    const byKind: Partial<Record<LimitKind, { paise: number; entries: number }>> = {};
    for (const e of entries) {
      const kind = limitKind(e.type, e.mode);
      if (!counted(kind, rules.counts, me.counts)) continue;
      const b = (byKind[kind!] ??= { paise: 0, entries: 0 });
      b.paise += e.amount;
      b.entries += 1;
    }
    return {
      date,
      hasLimit,
      limitPaise: r.limitPaise,
      usedPaise: r.usedPaise,
      leftPaise: left(r),
      status: limitStatus(r, rules.warnAtPercent),
      warn: r.limitPaise > 0 && r.usedPaise * 100 >= r.limitPaise * rules.warnAtPercent,
      maxSinglePaise: me.maxSingle || null,
      byKind,
      request: request ? this.requestView(request) : null,
      canRequest: hasLimit && rules.allowRequests && me.canRequestMore,
      enforce: rules.enforce,
      resetAt: rules.resetAt,
    };
  }

  /** Cashier dashboard card (null for people without a limit). */
  async workLimit(auth: AuthContext) {
    const m = await this.mine(auth);
    if (!m.hasLimit) return null;
    return { limitPaise: m.limitPaise, usedPaise: m.usedPaise, leftPaise: m.leftPaise, status: m.status, warn: m.warn, request: m.request ? { id: m.request.id, amountPaise: m.request.amountPaise } : null };
  }

  async history(staffNo: string, days: number, auth: AuthContext) {
    const [s] = await this.db.select({ id: staff.id, staffNo: staff.staffNo }).from(staff).where(eq(staff.staffNo, staffNo.toUpperCase()));
    if (!s) throw Errors.notFound('Staff member');
    if (s.id !== auth.staff.id && !(await this.mayTopUp(auth))) throw Errors.forbidden();
    const to = this.clock.today();
    const rows = await this.db
      .select({ date: staffDailyLimits.businessDate, limitPaise: staffDailyLimits.limitPaise, usedPaise: staffDailyLimits.usedPaise })
      .from(staffDailyLimits)
      .where(and(eq(staffDailyLimits.staffId, s.id), between(staffDailyLimits.businessDate, addDays(to, -(days - 1)), to)))
      .orderBy(asc(staffDailyLimits.businessDate));
    return { staffNo: s.staffNo, days: rows };
  }
}
