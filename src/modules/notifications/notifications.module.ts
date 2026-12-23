import { Inject, Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { JobQueue, JobRunner } from '../../infra/queue/queue';
import { LoansModule } from '../loans/loans.module';
import { MailDelivery, MAIL_MAX_ATTEMPTS, OutboxDispatcher } from './dispatcher.service';
import { JobsService } from './jobs.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { SummaryService } from './summary.service';

/** How often the worker looks for new events, re-queues lost emails and checks the daily jobs. */
export const SCHEDULES = { dispatchMs: 3_000, mailSweepMs: 120_000, tickMs: 60_000 } as const;

/** What the worker does for this module's jobs. */
@Injectable()
export class NotificationJobs implements OnModuleInit {
  constructor(
    @Inject(JobRunner) private readonly runner: JobRunner,
    @Inject(JobQueue) private readonly queue: JobQueue,
    @Inject(OutboxDispatcher) private readonly dispatcher: OutboxDispatcher,
    @Inject(MailDelivery) private readonly mail: MailDelivery,
    @Inject(JobsService) private readonly jobs: JobsService,
  ) {}

  private queueEmails(ids: string[]) {
    return Promise.all(
      ids.map((id) => this.queue.add('mail.send', { id }, { jobId: `mail-${id}`, attempts: MAIL_MAX_ATTEMPTS, backoff: { type: 'exponential', delay: 30_000 } })),
    );
  }

  onModuleInit() {
    this.runner.handle('outbox.dispatch', async () => {
      const r = await this.dispatcher.runOnce();
      await this.queueEmails(r.emails);
      return { events: r.events, emails: r.emails.length };
    });
    this.runner.handle('mail.send', async (data) => this.mail.send(String(data.id)));
    this.runner.handle('mail.sweep', async () => {
      const ids = await this.mail.stale();
      await this.queueEmails(ids);
      return { requeued: ids.length };
    });
    this.runner.handle('daily.tick', async () => ({ ran: await this.jobs.tick() }));
    this.runner.schedule('outbox-dispatch', SCHEDULES.dispatchMs, 'outbox.dispatch');
    this.runner.schedule('mail-sweep', SCHEDULES.mailSweepMs, 'mail.sweep');
    this.runner.schedule('daily-tick', SCHEDULES.tickMs, 'daily.tick');
  }
}

/**
 * Notifications (backend plan M13, module 12): the bell API, the outbox dispatcher, email delivery
 * with retries, the 7 PM summary, the branch cash summary and the daily overdue scan. Other modules
 * only use `Notify` (global, notify.ts).
 */
@Module({
  imports: [LoansModule],
  controllers: [NotificationsController],
  providers: [NotificationsService, OutboxDispatcher, MailDelivery, SummaryService, JobsService, NotificationJobs],
  exports: [OutboxDispatcher, MailDelivery, JobsService],
})
export class NotificationsModule {}
