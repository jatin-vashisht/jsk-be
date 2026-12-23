import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { rupees } from '../../common/money';
import type { DbOrTx } from '../../db/db.module';
import { SocietyPolicy } from '../settings/society-policy';
import { shortDay, type SummaryEvent } from './notification-rules';
import type { Delivery } from './dispatcher.service';

type StaffDay = { id: string; email: string | null; full_name: string; role_code: string; branch_id: string; entries: string; in_paise: string; out_paise: string; limit_paise: string | null; used_paise: string | null; society: boolean };
const n = (v: unknown) => Number(v ?? 0);

/**
 * The 7 PM daily summary (N17, preference "summary") and the branch cash summary for branch
 * managers (N18, Society settings → "Daily cash summary to branch manager"). Each person gets their
 * own numbers, so these are built here instead of by messageFor.
 */
@Injectable()
export class SummaryService {
  constructor(@Inject(SocietyPolicy) private readonly policy: SocietyPolicy) {}

  async deliveries(tx: DbOrTx, e: SummaryEvent): Promise<Delivery[]> {
    return e.type === 'summary.daily' ? this.daily(tx, e.date) : this.cash(tx, e.date);
  }

  private async daily(tx: DbOrTx, date: string): Promise<Delivery[]> {
    const { rows } = await tx.execute<StaffDay>(sql`
      select s.id, s.email, s.full_name, s.role_code, s.branch_id,
             count(t.id) as entries,
             coalesce(sum(t.amount_paise) filter (where t.direction = 'in'), 0) as in_paise,
             coalesce(sum(t.amount_paise) filter (where t.direction = 'out'), 0) as out_paise,
             max(l.limit_paise) as limit_paise, max(l.used_paise) as used_paise,
             exists (select 1 from role_permissions rp where rp.role_code = s.role_code and rp.permission_key = 'dashboard.society') as society
      from staff s
      left join transactions t on t.posted_by_staff_id = s.id and t.business_date = ${date} and t.status in ('completed', 'reversed')
      left join staff_daily_limits l on l.staff_id = s.id and l.business_date = ${date}
      where s.status = 'active'
      group by s.id`);
    const [society] = (
      await tx.execute<{ entries: string; in_paise: string; out_paise: string; members_waiting: string; loans_waiting: string; held: string; day: string | null }>(sql`
      select (select count(*) from transactions where business_date = ${date} and status in ('completed', 'reversed')) as entries,
             (select coalesce(sum(amount_paise), 0) from transactions where business_date = ${date} and status in ('completed', 'reversed') and direction = 'in') as in_paise,
             (select coalesce(sum(amount_paise), 0) from transactions where business_date = ${date} and status in ('completed', 'reversed') and direction = 'out') as out_paise,
             (select count(*) from members where status = 'pending_approval') as members_waiting,
             (select count(*) from loans where status = 'pending_approval') as loans_waiting,
             (select count(*) from transactions where status = 'pending_countersign') as held,
             (select status from day_books where business_date = ${date}) as day`)
    ).rows;
    const prefs = await tx.execute<{ staff_id: string; in_app: boolean; email: boolean }>(sql`select staff_id, in_app, email from staff_notification_preferences where event_code = 'summary'`);
    const chosen = new Map(prefs.rows.map((p) => [p.staff_id, p]));
    const day = shortDay(date);

    return rows.flatMap((s) => {
      const pref = chosen.get(s.id);
      const channels = { inApp: pref ? pref.in_app : false, email: pref ? pref.email : true, sms: false };
      if (!channels.inApp && !channels.email) return [];
      const lines = [`Your entries: ${n(s.entries)} · ${rupees(n(s.in_paise))} in · ${rupees(n(s.out_paise))} out`];
      if (s.limit_paise != null && n(s.limit_paise) > 0) lines.push(`Daily limit: ${rupees(n(s.used_paise))} used of ${rupees(n(s.limit_paise))}`);
      if (s.society) {
        lines.push(
          `Society: ${n(society.entries)} entries · ${rupees(n(society.in_paise))} in · ${rupees(n(society.out_paise))} out`,
          `Waiting: ${n(society.members_waiting)} members and ${n(society.loans_waiting)} loans to approve, ${n(society.held)} withdrawals to countersign`,
          `Day book: ${society.day === 'approved' ? 'approved, the day is closed' : society.day === 'counted' ? 'cash counted, waiting for approval' : 'not closed yet'}`,
        );
      }
      return [
        {
          staffId: s.id,
          email: s.email,
          channels,
          message: { category: 'system', pref: 'summary', title: `Daily summary · ${day}`, body: lines.join('\n'), link: s.society ? '/dashboard' : `/reports/day-book?date=${date}`, actions: null },
        },
      ];
    });
  }

  private async cash(tx: DbOrTx, date: string): Promise<Delivery[]> {
    const policy = await this.policy.memberNotifications();
    if (!policy.branchCashSummary) return [];
    const { rows } = await tx.execute<{ id: string; email: string | null; branch_name: string; staff_name: string | null; cash_in: string; cash_out: string; entries: string }>(sql`
      select m.id, m.email, b.name as branch_name, p.full_name as staff_name,
             coalesce(sum(t.amount_paise) filter (where t.direction = 'in'), 0) as cash_in,
             coalesce(sum(t.amount_paise) filter (where t.direction = 'out'), 0) as cash_out,
             count(t.id) as entries
      from staff m
      join branches b on b.id = m.branch_id
      left join transactions t on t.branch_id = m.branch_id and t.business_date = ${date} and t.mode = 'cash' and t.status in ('completed', 'reversed')
      left join staff p on p.id = t.posted_by_staff_id
      where m.status = 'active' and m.role_code = 'BRANCH_MANAGER'
      group by m.id, m.email, b.name, p.full_name
      order by m.id, p.full_name`);
    const byManager = new Map<string, typeof rows>();
    rows.forEach((r) => byManager.set(r.id, [...(byManager.get(r.id) ?? []), r]));
    return [...byManager.values()].map((list) => {
      const first = list[0];
      const staffLines = list.filter((r) => r.staff_name).map((r) => `${r.staff_name}: ${n(r.entries)} entries · ${rupees(n(r.cash_in))} in · ${rupees(n(r.cash_out))} out`);
      const totalIn = list.reduce((s, r) => s + n(r.cash_in), 0);
      const totalOut = list.reduce((s, r) => s + n(r.cash_out), 0);
      return {
        staffId: first.id,
        email: first.email,
        channels: { inApp: false, email: true, sms: false },
        message: {
          category: 'system' as const,
          pref: null,
          title: `Cash summary · ${first.branch_name} · ${shortDay(date)}`,
          body: [`Cash in ${rupees(totalIn)} · cash out ${rupees(totalOut)} · net ${rupees(totalIn - totalOut)}`, ...(staffLines.length ? staffLines : ['No cash entries today.'])].join('\n'),
          link: `/reports/day-book?date=${date}&cashOnly=true`,
          actions: null,
        },
      };
    });
  }
}
