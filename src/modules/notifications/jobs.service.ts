import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Clock } from '../../common/clock';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { LoanListsService } from '../loans/loan-lists.service';
import { SocietyPolicy } from '../settings/society-policy';
import { Notify } from './notify';
import { jobRuns } from './notifications.schema';

/** "HH:MM" in the society's time zone. */
export function clockTime(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
}

/** When each daily job runs (India time). The branch cash summary time comes from Society settings. */
export const JOB_TIMES = { overdueScan: '11:00', dailySummary: '19:00' } as const;

/**
 * The daily jobs (PRD §6.10, §7 N15–N18). The worker calls `tick()` every minute; a job runs once
 * its time has passed and it hasn't run for today (`job_runs`), so a worker that was down at 7 PM
 * still sends the summary when it comes back. Each job writes its outbox events in the same
 * transaction as its `job_runs` row.
 */
@Injectable()
export class JobsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(Notify) private readonly notify: Notify,
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
    @Inject(LoanListsService) private readonly loans: LoanListsService,
  ) {}

  /** Runs `job` for `runKey` once: false when it already ran. */
  private async once(name: string, runKey: string, job: (tx: DbOrTx) => Promise<unknown>): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const claimed = await tx.insert(jobRuns).values({ name, runKey, ranAt: this.clock.now() }).onConflictDoNothing().returning({ name: jobRuns.name });
      if (!claimed.length) return false;
      const result = await job(tx);
      await tx
        .update(jobRuns)
        .set({ result: (result ?? null) as object })
        .where(sql`${jobRuns.name} = ${name} and ${jobRuns.runKey} = ${runKey}`);
      return true;
    });
  }

  /** Everything due at the current time. Returns the jobs that ran. */
  async tick(): Promise<string[]> {
    const today = this.clock.today();
    const now = clockTime(this.clock.now(), this.clock.timeZone);
    const ran: string[] = [];
    const settings = await this.policy.memberNotifications();
    if (now >= JOB_TIMES.overdueScan && (await this.once('overdue-scan', today, (tx) => this.overdueScan(tx, settings)))) ran.push('overdue-scan');
    if (settings.branchCashSummary && now >= settings.branchCashSummaryAt && (await this.once('cash-summary', today, (tx) => this.notify.emit(tx, { type: 'cash.summary', date: today }))))
      ran.push('cash-summary');
    if (now >= JOB_TIMES.dailySummary && (await this.once('daily-summary', today, (tx) => this.notify.emit(tx, { type: 'summary.daily', date: today })))) ran.push('daily-summary');
    return ran;
  }

  /** N15 + N16: loans newly N+ days overdue → staff in-app/email; letters for their guarantors when switched on. */
  async overdueScan(tx: DbOrTx, s: { guarantorAlert: boolean; guarantorAlertDaysOverdue: number }) {
    const days = s.guarantorAlertDaysOverdue;
    const r = await this.loans.overdueScan(tx, days, s.guarantorAlert);
    if (r.loans.length) await this.notify.emit(tx, { type: 'loans.overdue', date: this.clock.today(), days, loans: r.loans, guarantorLetters: r.letters });
    return { loans: r.loans.length, letters: r.letters };
  }
}

