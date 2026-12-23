import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { NOTIFICATION_CATEGORIES } from './notifications.schema';

/** Notifications bell and page (PRD §5.36). */
export const BELL_TABS = ['all', 'unread', 'approvals', 'loans'] as const;

export class NotificationsQueryDto extends createZodDto(
  z.object({
    tab: z.enum(BELL_TABS).default('all').describe('approvals = approvals and limit requests; loans = loans and overdue'),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
  }),
) {}

const item = z.object({
  id: z.uuid(),
  category: z.enum(NOTIFICATION_CATEGORIES),
  module: z.string().describe('Shown on the item: Approvals, Loans, Daily limits, Day book, Help, System'),
  title: z.string(),
  body: z.string(),
  link: z.string().nullable(),
  time: z.string().describe('10:42 AM'),
  group: z.string().describe('Today, Yesterday or the date'),
  createdAt: z.string(),
  read: z.boolean(),
  actions: z.object({ kind: z.literal('limit_request'), requestId: z.string() }).nullable().describe('Inline Approve / Decline for an extra-limit request (only while it is still waiting)'),
});

export class NotificationsDto extends createZodDto(
  z.object({
    items: z.array(item),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
    counts: z.object({ all: z.number().int(), unread: z.number().int(), approvals: z.number().int(), loans: z.number().int() }),
  }),
) {}

export class UnreadDto extends createZodDto(z.object({ unread: z.number().int() })) {}
export class MarkedDto extends createZodDto(z.object({ marked: z.number().int() })) {}
export class NotificationIdDto extends createZodDto(z.object({ id: z.uuid({ error: 'Unknown notification' }) })) {}
