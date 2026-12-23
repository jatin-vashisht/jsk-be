import { Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { addDays, dateInZone, formatTime } from '../../common/dates';
import { Errors } from '../../common/errors';
import { DB, type Db } from '../../db/db.module';
import { limitRequests } from '../limits/limits.schema';
import { dayGroup } from './notification-rules';
import { notifications, type NotificationCategory } from './notifications.schema';
import type { BELL_TABS } from './notifications.dto';

const MODULE_LABEL: Record<NotificationCategory, string> = { approvals: 'Approvals', loans: 'Loans', limits: 'Daily limits', daybook: 'Day book', help: 'Help', system: 'System' };
/** Bell chips: Approvals = things waiting for a decision (approvals + limit requests), Loans = loans and overdue. */
const TAB_CATEGORIES: Record<'approvals' | 'loans', NotificationCategory[]> = { approvals: ['approvals', 'limits'], loans: ['loans'] };

/** The bell and the notifications page (PRD §5.36): the signed-in person's in-app notifications. */
@Injectable()
export class NotificationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
  ) {}

  private mine(auth: AuthContext): SQL {
    return and(eq(notifications.staffId, auth.staff.id), eq(notifications.channel, 'in_app'))!;
  }

  private tabWhere(tab: (typeof BELL_TABS)[number]): SQL | undefined {
    if (tab === 'unread') return isNull(notifications.readAt);
    if (tab === 'approvals' || tab === 'loans') return inArray(notifications.category, TAB_CATEGORIES[tab]);
    return undefined;
  }

  async list(auth: AuthContext, q: { tab: (typeof BELL_TABS)[number]; page: number; pageSize: number }) {
    const mine = this.mine(auth);
    const where = and(mine, this.tabWhere(q.tab));
    const [rows, [counts]] = await Promise.all([
      this.db
        .select()
        .from(notifications)
        .where(where)
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      this.db
        .select({
          all: count(),
          unread: sql<number>`count(*) filter (where ${notifications.readAt} is null)`,
          approvals: sql<number>`count(*) filter (where ${notifications.category} in ('approvals', 'limits'))`,
          loans: sql<number>`count(*) filter (where ${notifications.category} = 'loans')`,
        })
        .from(notifications)
        .where(mine),
    ]);
    // Inline Approve / Decline only while the extra-limit request is still waiting.
    const requestIds = rows.map((r) => (r.actions as { requestId?: string } | null)?.requestId).filter((x): x is string => !!x);
    const pending = new Set(
      requestIds.length
        ? (await this.db.select({ id: limitRequests.id }).from(limitRequests).where(and(inArray(limitRequests.id, requestIds), eq(limitRequests.status, 'pending')))).map((r) => r.id)
        : [],
    );
    const tz = this.clock.timeZone;
    const today = this.clock.today();
    const yesterday = addDays(today, -1);
    const total = q.tab === 'all' ? Number(counts.all) : q.tab === 'unread' ? Number(counts.unread) : Number(counts[q.tab]);
    return {
      items: rows.map((r) => {
        const actions = r.actions as { kind: 'limit_request'; requestId: string } | null;
        return {
          id: r.id,
          category: r.category,
          module: MODULE_LABEL[r.category],
          title: r.title,
          body: r.body,
          link: r.link,
          time: formatTime(r.createdAt, tz),
          group: dayGroup(dateInZone(r.createdAt, tz), today, yesterday),
          createdAt: r.createdAt.toISOString(),
          read: r.readAt !== null,
          actions: actions && pending.has(actions.requestId) ? actions : null,
        };
      }),
      total,
      page: q.page,
      pageSize: q.pageSize,
      counts: { all: Number(counts.all), unread: Number(counts.unread), approvals: Number(counts.approvals), loans: Number(counts.loans) },
    };
  }

  async unread(auth: AuthContext) {
    const [r] = await this.db
      .select({ n: count() })
      .from(notifications)
      .where(and(this.mine(auth), isNull(notifications.readAt)));
    return { unread: Number(r.n) };
  }

  async markRead(id: string, auth: AuthContext) {
    const done = await this.db
      .update(notifications)
      .set({ readAt: this.clock.now() })
      .where(and(eq(notifications.id, id), this.mine(auth), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    if (!done.length) {
      const [exists] = await this.db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.id, id), this.mine(auth)));
      if (!exists) throw Errors.notFound('Notification');
    }
    return { marked: done.length };
  }

  async markAllRead(auth: AuthContext) {
    const done = await this.db
      .update(notifications)
      .set({ readAt: this.clock.now() })
      .where(and(this.mine(auth), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    return { marked: done.length };
  }
}
