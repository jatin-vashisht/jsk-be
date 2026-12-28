import { rupees } from '../../common/money';

/**
 * Settings → Notification preferences (PRD §5.33c): the events a staff member can choose channels for.
 * The Notifications module (12) reads these choices when it delivers. Staff messages go by email
 * (decision D7), so SMS is not offered to staff yet and the defaults use email where the mock had SMS.
 */
export const NOTIFICATION_CHANNELS = [
  { code: 'inApp', label: 'In-app', available: true },
  { code: 'sms', label: 'SMS', available: false },
  { code: 'email', label: 'Email', available: true },
] as const;

export type ChannelChoice = { inApp: boolean; sms: boolean; email: boolean };
type Context = { withdrawalApprovalAbovePaise: number };

export const NOTIFICATION_EVENTS: { code: string; label: (c: Context) => string; defaults: ChannelChoice }[] = [
  { code: 'limit', label: () => 'Staff limit used up / extra limit request', defaults: { inApp: true, sms: false, email: true } },
  { code: 'approval', label: () => 'New member or loan waiting for approval', defaults: { inApp: true, sms: false, email: true } },
  { code: 'overdue', label: () => 'Loan overdue by 30+ days', defaults: { inApp: true, sms: false, email: true } },
  { code: 'withdrawal', label: (c) => `Large withdrawal (over ${rupees(c.withdrawalApprovalAbovePaise)})`, defaults: { inApp: true, sms: false, email: true } },
  { code: 'summary', label: () => 'Daily summary at 7:00 PM', defaults: { inApp: false, sms: false, email: true } },
  { code: 'report', label: () => 'Scheduled report ready', defaults: { inApp: true, sms: false, email: true } },
];
export const NOTIFICATION_EVENT_CODES = NOTIFICATION_EVENTS.map((e) => e.code);
