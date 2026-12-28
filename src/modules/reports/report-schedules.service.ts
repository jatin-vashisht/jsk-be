import { HttpStatus, Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { AppError, Errors, FieldErrors } from '../../common/errors';
import { DB, type Db } from '../../db/db.module';
import { JobRunner } from '../../infra/queue/queue';
import { AccessService } from '../access/access.service';
import type { RoleCode } from '../access/permissions';
import { StaffDirectory } from '../auth/staff-directory';
import { Notify } from '../notifications/notify';
import { staff } from '../staff/staff.schema';
import { reportDef } from './report-catalogue';
import { reportSchedules } from './reports.schema';
import { ReportsService } from './reports.service';
import { nextRunAt, scheduleLabel, type ScheduleTiming } from './schedule-rules';

export type ScheduleInput = { reportCode?: string; frequency?: string; at?: string; dayOfWeek?: number | null; dayOfMonth?: number | null; recipients?: string[]; days?: number | null };
type Row = typeof reportSchedules.$inferSelect;

/** Parameters a schedule can leave to the run: the date (today), ranges (financial year to date), FD days (30). */
const AUTO_PARAMS = new Set(['date', 'from', 'to', 'asOf', 'days']);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Scheduled reports (DEC-26). Each minute the worker runs the schedules that are due, as their owner (so the report
 * shows what that person may see), tells the recipients and moves on to the next run. A failure is kept on the
 * schedule and it is tried again at the next run.
 */
@Injectable()
export class ReportSchedulesService implements OnModuleInit {
  private readonly logger = new Logger('ReportSchedules');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(ReportsService) private readonly reports: ReportsService,
    @Inject(StaffDirectory) private readonly directory: StaffDirectory,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(Notify) private readonly notify: Notify,
    @Inject(JobRunner) private readonly runner: JobRunner,
  ) {}

  onModuleInit() {
    this.runner.handle('reports.scheduled', async () => this.runDue());
    this.runner.schedule('reports-scheduled', 60_000, 'reports.scheduled');
  }

  /** Active staff who may see reports (the people a schedule can go to). */
  async recipients() {
    const rows = await this.db
      .select({ id: staff.id, staffNo: staff.staffNo, fullName: staff.fullName, roleCode: staff.roleCode })
      .from(staff)
      .where(eq(staff.status, 'active'))
      .orderBy(asc(staff.fullName));
    const out: { staffNo: string; fullName: string; id: string }[] = [];
    for (const r of rows) {
      const perms = await this.access.permissionsFor(r.id, r.roleCode as RoleCode);
      if (r.roleCode === 'SUPER_ADMIN' || perms.has('reports.view')) out.push(r);
    }
    return out;
  }

  private async validate(input: ScheduleInput, partial: boolean) {
    const e: Record<string, string> = {};
    const def = input.reportCode !== undefined ? reportDef(input.reportCode) : undefined;
    if (!partial || input.reportCode !== undefined) {
      if (!def || def.params === null) e.reportCode = 'Choose a report from the library';
      else if (def.params.some((p) => p.required && !AUTO_PARAMS.has(p.name))) e.reportCode = `${def.title} needs a ${def.params.find((p) => p.required && !AUTO_PARAMS.has(p.name))!.label.toLowerCase()}, so it can't run on a schedule`;
    }
    if ((!partial || input.frequency !== undefined) && !['daily', 'weekly', 'monthly'].includes(input.frequency ?? '')) e.frequency = 'Daily, weekly or monthly';
    if ((!partial || input.at !== undefined) && !TIME.test(input.at ?? '')) e.at = 'A time like 20:00';
    if (input.frequency === 'weekly' && !(Number.isInteger(input.dayOfWeek) && input.dayOfWeek! >= 1 && input.dayOfWeek! <= 7)) e.dayOfWeek = 'Choose the day of the week';
    if (input.frequency === 'monthly' && !(Number.isInteger(input.dayOfMonth) && input.dayOfMonth! >= 1 && input.dayOfMonth! <= 28)) e.dayOfMonth = 'A day from 1 to 28';
    let recipientIds: string[] | undefined;
    if (!partial || input.recipients !== undefined) {
      const wanted = [...new Set(input.recipients ?? [])];
      const allowed = await this.recipients();
      const byNo = new Map(allowed.map((r) => [r.staffNo, r.id]));
      const unknown = wanted.filter((n) => !byNo.has(n));
      if (!wanted.length) e.recipients = 'Choose at least one person';
      else if (wanted.length > 20) e.recipients = 'At most 20 people';
      else if (unknown.length) e.recipients = `${unknown.join(', ')} can't receive reports (not active or no reports access)`;
      else recipientIds = wanted.map((n) => byNo.get(n)!);
    }
    if (Object.keys(e).length) throw new FieldErrors(e);
    return { def, recipientIds };
  }

  async list() {
    const rows = await this.db.select().from(reportSchedules).orderBy(asc(reportSchedules.createdAt));
    return this.views(rows);
  }

  async create(input: ScheduleInput, auth: AuthContext) {
    const { def, recipientIds } = await this.validate(input, false);
    const timing: ScheduleTiming = { frequency: input.frequency as ScheduleTiming['frequency'], at: input.at!, dayOfWeek: input.dayOfWeek ?? null, dayOfMonth: input.dayOfMonth ?? null };
    const [row] = await this.db
      .insert(reportSchedules)
      .values({
        code: def!.code,
        params: input.days ? { days: input.days } : {},
        frequency: timing.frequency,
        at: timing.at,
        dayOfWeek: timing.frequency === 'weekly' ? timing.dayOfWeek : null,
        dayOfMonth: timing.frequency === 'monthly' ? timing.dayOfMonth : null,
        recipientStaffIds: recipientIds!,
        nextRunAt: nextRunAt(timing, this.clock.now()),
        createdByStaffId: auth.staff.id,
        createdAt: this.clock.now(),
      })
      .returning();
    return (await this.views([row]))[0];
  }

  private async own(id: string, auth: AuthContext) {
    const [row] = await this.db.select().from(reportSchedules).where(eq(reportSchedules.id, id)).limit(1);
    if (!row) throw Errors.notFound('Schedule');
    if (row.createdByStaffId !== auth.staff.id && auth.staff.roleCode !== 'SUPER_ADMIN') throw new AppError(HttpStatus.FORBIDDEN, 'NOT_YOUR_SCHEDULE', 'Only the person who made this schedule (or the super admin) can change it.');
    return row;
  }

  async update(id: string, input: ScheduleInput & { active?: boolean }, auth: AuthContext) {
    const row = await this.own(id, auth);
    const merged: ScheduleInput = { frequency: row.frequency, at: row.at, dayOfWeek: row.dayOfWeek, dayOfMonth: row.dayOfMonth, ...input };
    const { recipientIds } = await this.validate(merged, true);
    const timing: ScheduleTiming = { frequency: merged.frequency as ScheduleTiming['frequency'], at: merged.at!, dayOfWeek: merged.dayOfWeek ?? null, dayOfMonth: merged.dayOfMonth ?? null };
    const [saved] = await this.db
      .update(reportSchedules)
      .set({
        frequency: timing.frequency,
        at: timing.at,
        dayOfWeek: timing.frequency === 'weekly' ? timing.dayOfWeek : null,
        dayOfMonth: timing.frequency === 'monthly' ? timing.dayOfMonth : null,
        ...(recipientIds ? { recipientStaffIds: recipientIds } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        nextRunAt: nextRunAt(timing, this.clock.now()),
      })
      .where(eq(reportSchedules.id, row.id))
      .returning();
    return (await this.views([saved]))[0];
  }

  async remove(id: string, auth: AuthContext) {
    const row = await this.own(id, auth);
    await this.db.delete(reportSchedules).where(eq(reportSchedules.id, row.id));
  }

  /** Runs every due schedule (the worker calls this each minute). */
  async runDue() {
    const now = this.clock.now();
    const due = await this.db.select().from(reportSchedules).where(and(eq(reportSchedules.active, true), lte(reportSchedules.nextRunAt, now))).limit(20);
    let done = 0;
    let failed = 0;
    for (const s of due) {
      const timing: ScheduleTiming = { frequency: s.frequency, at: s.at, dayOfWeek: s.dayOfWeek, dayOfMonth: s.dayOfMonth };
      const next = nextRunAt(timing, now);
      try {
        const owner = await this.directory.findById(s.createdByStaffId);
        if (!owner || owner.status !== 'active') throw new Error('The person who scheduled it is no longer active');
        const { status: _st, tempPasswordExpiresAt: _t, signInAlerts: _a, ...fields } = owner;
        const auth: AuthContext = { sessionId: 'scheduler', staff: fields, permissions: await this.access.permissionsFor(owner.id, owner.roleCode) };
        if (owner.roleCode !== 'SUPER_ADMIN' && !auth.permissions.has('reports.view')) throw new Error('The person who scheduled it can no longer see reports');
        const run = await this.reports.run(s.code, s.params as Record<string, string | number>, auth, { ip: null, userAgent: 'report scheduler', sessionId: null });
        const recipients = await this.db.select({ id: staff.id }).from(staff).where(and(inArray(staff.id, s.recipientStaffIds.length ? s.recipientStaffIds : [owner.id]), eq(staff.status, 'active')));
        await this.notify.emit(this.db, { type: 'report.scheduled_ready', reportTitle: run.title, fileName: run.fileName ?? run.code, rows: run.rows, label: scheduleLabel(timing), staffIds: recipients.map((r) => r.id) }, `report-schedule:${s.id}:${now.toISOString()}`);
        await this.db.update(reportSchedules).set({ lastRunAt: now, lastRunId: run.id, lastError: null, nextRunAt: next }).where(eq(reportSchedules.id, s.id));
        done++;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        this.logger.warn(`Scheduled ${s.code} (${s.id}) failed: ${message}`);
        await this.db.update(reportSchedules).set({ lastRunAt: now, lastError: message.slice(0, 300), nextRunAt: next }).where(eq(reportSchedules.id, s.id));
        failed++;
      }
    }
    return { due: due.length, done, failed };
  }

  private async views(rows: Row[]) {
    const ids = [...new Set(rows.flatMap((r) => [...r.recipientStaffIds, r.createdByStaffId]))];
    const people = ids.length ? await this.db.select({ id: staff.id, staffNo: staff.staffNo, fullName: staff.fullName }).from(staff).where(inArray(staff.id, ids)) : [];
    const who = new Map(people.map((p) => [p.id, { staffNo: p.staffNo, fullName: p.fullName }]));
    return rows.map((r) => ({
      id: r.id,
      reportCode: r.code,
      reportTitle: reportDef(r.code)?.title ?? r.code,
      frequency: r.frequency,
      at: r.at,
      dayOfWeek: r.dayOfWeek,
      dayOfMonth: r.dayOfMonth,
      label: scheduleLabel({ frequency: r.frequency, at: r.at, dayOfWeek: r.dayOfWeek, dayOfMonth: r.dayOfMonth }),
      recipients: r.recipientStaffIds.map((id) => who.get(id)).filter(Boolean),
      active: r.active,
      nextRunAt: r.nextRunAt.toISOString(),
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      lastRunId: r.lastRunId,
      lastError: r.lastError,
      createdBy: who.get(r.createdByStaffId) ?? null,
    }));
  }
}
