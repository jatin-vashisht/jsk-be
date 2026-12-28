import { formatDayLabel, type IsoDate } from '../../common/dates';
import { rupees } from '../../common/money';
import type { NotificationCategory } from './notifications.schema';

/**
 * What each event says and who gets it (PRD §7 notifications catalogue, §5.36 bell). Pure, so the
 * wording and the audience are unit-tested. `pref` links an event to Settings → Notification
 * preferences (staff/notification-events.ts); events without one are in-app only.
 */
export type NotifyEvent =
  | { type: 'limit.requested'; requestId: string; staffId: string; staffName: string; amountPaise: number; message: string }
  | { type: 'limit.decided'; requestId: string; staffId: string; approved: boolean; amountPaise: number; byName: string }
  | { type: 'limit.topped_up'; staffId: string; amountPaise: number; byName: string; reason: string | null }
  | { type: 'limit.warning'; staffId: string; staffName: string; usedPaise: number; limitPaise: number; percent: number }
  | { type: 'member.registered'; memberNo: string; memberName: string; byName: string }
  | { type: 'loan.awaiting_approval'; loanNo: string; memberName: string; amountPaise: number; byName: string }
  | { type: 'loan.top_up_requested'; loanNo: string; ref: string; memberName: string; amountPaise: number; months: number; byName: string; byStaffId: string }
  | { type: 'loan.decided'; loanNo: string; memberName: string; approved: boolean; reason: string | null; toStaffId: string | null; byName: string }
  | { type: 'withdrawal.held'; txnNo: string; accountNo: string; memberName: string; amountPaise: number; posterId: string; posterName: string }
  | { type: 'daybook.counted'; date: IsoDate; countedPaise: number; differenceText: string; byName: string }
  | { type: 'daybook.approved'; date: IsoDate; countedById: string | null; closingPaise: number; byName: string }
  | { type: 'loans.overdue'; date: IsoDate; days: number; loans: { loanNo: string; memberName: string; daysOverdue: number }[]; guarantorLetters: number }
  | { type: 'ticket.updated'; ticketNo: string; subject: string; status: string; toStaffId: string; byName: string; comment: string | null }
  | { type: 'ticket.raised'; ticketNo: string; subject: string; category: string; byName: string }
  | { type: 'report.scheduled_ready'; reportTitle: string; fileName: string; rows: number; label: string; staffIds: string[] };

/** Built per person by the SummaryService (each person's own numbers), not by messageFor. */
export type SummaryEvent = { type: 'summary.daily'; date: IsoDate } | { type: 'cash.summary'; date: IsoDate };
export type OutboxEvent = NotifyEvent | SummaryEvent;

export type PrefEvent = 'limit' | 'approval' | 'overdue' | 'withdrawal' | 'summary' | 'report';

export type Message = {
  category: NotificationCategory;
  pref: PrefEvent | null;
  title: string;
  body: string;
  link: string | null;
  actions: { kind: 'limit_request'; requestId: string } | null;
};

/** Who receives it: holders of a permission (optionally without some people), or named staff. */
export type Audience = { permission: string; also?: { role: string }; except?: string[] } | { staffIds: string[] };

/** "Wed, 11 Nov" */
export const shortDay = (date: IsoDate) => formatDayLabel(date).replace(/ \d{4}$/, '');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function messageFor(e: NotifyEvent): Message {
  const base = { actions: null } as const;
  switch (e.type) {
    case 'limit.requested':
      return { ...base, category: 'limits', pref: 'limit', title: `${e.staffName} asked for ${rupees(e.amountPaise)} more limit`, body: e.message, link: `/top-up?approve=${e.requestId}`, actions: { kind: 'limit_request', requestId: e.requestId } };
    case 'limit.decided':
      return {
        ...base,
        category: 'limits',
        pref: null,
        title: e.approved ? `Extra limit approved: ${rupees(e.amountPaise)}` : 'Your extra limit request was declined',
        body: e.approved ? `${e.byName} topped up your limit for today.` : `Declined by ${e.byName}.`,
        link: '/dashboard',
      };
    case 'limit.topped_up':
      return { ...base, category: 'limits', pref: null, title: `Your limit was topped up by ${rupees(e.amountPaise)}`, body: e.reason ? `${e.byName} · ${e.reason}` : `By ${e.byName}`, link: '/dashboard' };
    case 'limit.warning':
      return {
        ...base,
        category: 'limits',
        pref: 'limit',
        title: e.percent >= 100 ? `${e.staffName} has used all of today's limit` : `${e.staffName} has used ${e.percent}% of today's limit`,
        body: `${rupees(e.usedPaise)} of ${rupees(e.limitPaise)} used.`,
        link: '/top-up',
      };
    case 'member.registered':
      return { ...base, category: 'approvals', pref: 'approval', title: 'New member waiting for approval', body: `${e.memberName} (${e.memberNo}) · registered by ${e.byName}`, link: `/members/${e.memberNo}` };
    case 'loan.awaiting_approval':
      return { ...base, category: 'approvals', pref: 'approval', title: `Loan ${e.loanNo} is waiting for approval`, body: `${e.memberName} · ${rupees(e.amountPaise)} · guarantor funds blocked by ${e.byName}`, link: `/loans/${e.loanNo}` };
    case 'report.scheduled_ready':
      return { ...base, category: 'system', pref: 'report', title: `Scheduled report ready: ${e.reportTitle}`, body: `${e.fileName} · ${e.rows} row${e.rows === 1 ? '' : 's'} · ${e.label}. Download it from Reports → Export history.`, link: '/reports' };
    case 'loan.top_up_requested':
      return { ...base, category: 'approvals', pref: 'approval', title: `Top-up for ${e.loanNo} is waiting for approval`, body: `${e.memberName} · ${rupees(e.amountPaise)} more · ${e.months} months · requested by ${e.byName}`, link: `/loans/${e.loanNo}/top-up` };
    case 'loan.decided':
      return {
        ...base,
        category: 'loans',
        pref: null,
        title: e.approved ? `${e.loanNo} approved: ready to issue` : `${e.loanNo} was rejected`,
        body: e.approved ? `${e.memberName} · approved by ${e.byName}` : `${e.memberName} · ${e.byName}: ${e.reason ?? ''}`.trim(),
        link: `/loans/${e.loanNo}`,
      };
    case 'withdrawal.held':
      return { ...base, category: 'approvals', pref: 'withdrawal', title: `Large withdrawal needs your countersign: ${rupees(e.amountPaise)}`, body: `${e.memberName} · ${e.accountNo} · entered by ${e.posterName}`, link: `/transactions?status=pending` };
    case 'daybook.counted':
      return {
        ...base,
        category: 'approvals',
        pref: null,
        title: `Day book for ${shortDay(e.date)} is ready — closing cash ${e.differenceText}`,
        body: `${e.byName} counted ${rupees(e.countedPaise)}. Approve it to close the day.`,
        link: `/reports/day-book?date=${e.date}`,
      };
    case 'daybook.approved':
      return { ...base, category: 'daybook', pref: null, title: `Day book for ${shortDay(e.date)} approved — the day is closed`, body: `Closing cash ${rupees(e.closingPaise)} · approved by ${e.byName}`, link: `/reports/day-book?date=${e.date}` };
    case 'loans.overdue': {
      const n = e.loans.length;
      const names = e.loans
        .slice(0, 3)
        .map((l) => `${l.loanNo} (${l.memberName})`)
        .join(', ');
      return {
        ...base,
        category: 'loans',
        pref: 'overdue',
        title: `${plural(n, 'more loan')} ${n === 1 ? 'is' : 'are'} now ${e.days}+ days overdue — guarantors to be notified`,
        body: `${names}${n > 3 ? ` and ${n - 3} more` : ''}.${e.guarantorLetters ? ` ${plural(e.guarantorLetters, 'guarantor letter')} recorded for printing.` : ''}`,
        link: '/recovery-map',
      };
    }
    case 'ticket.raised':
      return { ...base, category: 'help', pref: null, title: `New ticket ${e.ticketNo}: ${e.subject}`, body: `${e.category} · raised by ${e.byName}`, link: `/help?ticket=${e.ticketNo}` };
    case 'ticket.updated':
      return { ...base, category: 'help', pref: null, title: `Ticket ${e.ticketNo} · ${e.status}`, body: e.comment ? `${e.byName}: ${e.comment}` : `${e.subject} · updated by ${e.byName}`, link: `/help?ticket=${e.ticketNo}` };
  }
}

export function audienceOf(e: NotifyEvent): Audience {
  switch (e.type) {
    case 'limit.requested':
      return { permission: 'limits.topup', except: [e.staffId] };
    case 'limit.warning':
      return { permission: 'limits.topup', except: [e.staffId] };
    case 'limit.decided':
    case 'limit.topped_up':
      return { staffIds: [e.staffId] };
    case 'member.registered':
      return { permission: 'members.approve' };
    case 'loan.awaiting_approval':
      return { permission: 'loans.approve' };
    case 'loan.top_up_requested':
      return { permission: 'superadmin', except: [e.byStaffId] };
    case 'report.scheduled_ready':
      return { staffIds: e.staffIds };
    case 'loan.decided':
      return { staffIds: e.toStaffId ? [e.toStaffId] : [] };
    case 'withdrawal.held':
      return { permission: 'withdrawals.approve', except: [e.posterId] };
    case 'daybook.counted':
      return { permission: 'superadmin' };
    case 'daybook.approved':
      return { staffIds: e.countedById ? [e.countedById] : [] };
    case 'loans.overdue':
      return { permission: 'loans.approve', also: { role: 'RECOVERY_AGENT' } };
    case 'ticket.raised':
      return { permission: 'superadmin' };
    case 'ticket.updated':
      return { staffIds: [e.toStaffId] };
  }
}

/** Plain-text email for a notification (links point at the staff app). */
export function emailFor(m: { title: string; body: string; link: string | null }, appUrl: string): { subject: string; text: string } {
  const lines = m.body ? [m.title, '', m.body] : [m.title];
  if (m.link) lines.push('', `Open: ${appUrl.replace(/\/$/, '')}${m.link}`);
  lines.push('', '—', 'JSK Society CRM · change which emails you get in Settings → Notification preferences.');
  return { subject: m.title, text: lines.join('\n') };
}

/** Bell grouping: "Today", "Yesterday" or the date. */
export function dayGroup(date: IsoDate, today: IsoDate, yesterday: IsoDate): string {
  if (date === today) return 'Today';
  if (date === yesterday) return 'Yesterday';
  return formatDayLabel(date);
}
