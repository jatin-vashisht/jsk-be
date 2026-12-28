import { eq } from 'drizzle-orm';
import { outboxEvents } from '../src/modules/notifications/notifications.schema';
import { reportRuns, reportSchedules } from '../src/modules/reports/reports.schema';
import { ReportSchedulesService } from '../src/modules/reports/report-schedules.service';
import { staff } from '../src/modules/staff/staff.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { createStaff, signIn } from './helpers/staff';

/**
 * Scheduled reports (DEC-26): a report runs daily, weekly or monthly at a set India time, as the person who scheduled
 * it; the chosen staff are told in the app and by email (a link, not the file). Test clock: Thu 12 Nov 2026, 4:00 PM.
 */
describe('Scheduled reports', () => {
  let t: TestApp;
  let accountant: string;
  let entry: string;
  let ids: Record<string, { id: string; staffNo: string }>;

  const as = (cookie: string) => ({
    get: (p: string) => t.request().get(`/api/v1${p}`).set('Cookie', cookie),
    post: (p: string, body: object) => t.request().post(`/api/v1${p}`).set('Cookie', cookie).send(body),
    patch: (p: string, body: object) => t.request().patch(`/api/v1${p}`).set('Cookie', cookie).send(body),
    del: (p: string) => t.request().delete(`/api/v1${p}`).set('Cookie', cookie),
  });

  beforeAll(async () => {
    t = await createTestApp();
    const ref = await resetDb(t.db);
    ids = {
      accountant: await createStaff(t.db, ref, { role: 'ACCOUNTANT', username: 'neha.g' }),
      manager: await createStaff(t.db, ref, { role: 'BRANCH_MANAGER', username: 'priya.s' }),
      entry: await createStaff(t.db, ref, { role: 'DATA_ENTRY', username: 'pooja.r' }),
    };
    accountant = await signIn(t, 'neha.g');
    entry = await signIn(t, 'pooja.r');
  });
  afterAll(() => t.close());

  it('recipients are the staff who can see reports', async () => {
    const { body } = await as(accountant).get('/reports/schedules/recipients').expect(200);
    const nos = body.map((r: { staffNo: string }) => r.staffNo);
    expect(nos).toEqual(expect.arrayContaining([ids.accountant.staffNo, ids.manager.staffNo]));
    expect(nos).not.toContain(ids.entry.staffNo);
  });

  it('creates a schedule with its next run and a label; rejects bad input', async () => {
    const { body } = await as(accountant).post('/reports/schedules', { reportCode: 'overdue-npa', frequency: 'daily', at: '20:00', recipients: [ids.accountant.staffNo, ids.manager.staffNo] }).expect(201);
    expect(body).toMatchObject({ reportCode: 'overdue-npa', reportTitle: 'Overdue & NPA', label: 'Every day at 8:00 PM', active: true, nextRunAt: new Date('2026-11-12T20:00:00+05:30').toISOString() });
    expect(body.recipients.map((r: { staffNo: string }) => r.staffNo).sort()).toEqual([ids.accountant.staffNo, ids.manager.staffNo].sort());

    const bad = await as(accountant).post('/reports/schedules', { reportCode: 'member-statement', frequency: 'weekly', at: '25:00', recipients: [ids.entry.staffNo] }).expect(400);
    expect(Object.keys(bad.body.fieldErrors).sort()).toEqual(['at', 'dayOfWeek', 'recipients', 'reportCode'].sort());
  });

  it('only staff who can see reports manage schedules', async () => {
    await as(entry).get('/reports/schedules').expect(403);
  });

  it('when due it runs as its owner, tells the recipients and moves to the next run; a failure is kept and retried next time', async () => {
    const [s] = await t.db.select().from(reportSchedules).limit(1);
    await t.db.update(reportSchedules).set({ nextRunAt: new Date('2026-11-12T15:00:00+05:30') }).where(eq(reportSchedules.id, s.id));
    const ran = await t.app.get(ReportSchedulesService).runDue();
    expect(ran).toEqual({ due: 1, done: 1, failed: 0 });

    const [run] = await t.db.select().from(reportRuns).where(eq(reportRuns.code, 'overdue-npa'));
    expect(run).toMatchObject({ status: 'done', requestedByStaffId: ids.accountant.id });
    const [after] = await t.db.select().from(reportSchedules).where(eq(reportSchedules.id, s.id));
    expect(after).toMatchObject({ lastRunId: run.id, lastError: null });
    // The clock says 4:00 PM, so the next 8:00 PM run is still today.
    expect(after.nextRunAt.toISOString()).toBe(new Date('2026-11-12T20:00:00+05:30').toISOString());
    const told = await t.db.select().from(outboxEvents);
    expect(told.map((o) => (o.payload as { type: string }).type)).toContain('report.scheduled_ready');

    // Not due again until 8:00 PM.
    expect(await t.app.get(ReportSchedulesService).runDue()).toEqual({ due: 0, done: 0, failed: 0 });

    // The owner is disabled: the run fails, the reason is kept, and it moves on.
    await t.db.update(staff).set({ status: 'disabled' }).where(eq(staff.id, ids.accountant.id));
    await t.db.update(reportSchedules).set({ nextRunAt: new Date('2026-11-12T15:00:00+05:30') }).where(eq(reportSchedules.id, s.id));
    expect(await t.app.get(ReportSchedulesService).runDue()).toEqual({ due: 1, done: 0, failed: 1 });
    const [failed] = await t.db.select().from(reportSchedules).where(eq(reportSchedules.id, s.id));
    expect(failed.lastError).toMatch(/no longer active/);
    await t.db.update(staff).set({ status: 'active' }).where(eq(staff.id, ids.accountant.id));
  });

  it('lists, pauses and deletes', async () => {
    const list = (await as(accountant).get('/reports/schedules').expect(200)).body;
    expect(list).toHaveLength(1);
    const id = list[0].id;
    const paused = (await as(accountant).patch(`/reports/schedules/${id}`, { active: false }).expect(200)).body;
    expect(paused.active).toBe(false);
    await as(accountant).del(`/reports/schedules/${id}`).expect(204);
    expect((await as(accountant).get('/reports/schedules').expect(200)).body).toEqual([]);
  });
});
