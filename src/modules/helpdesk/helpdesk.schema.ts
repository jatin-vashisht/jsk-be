import { check, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, oneOf, tstz, updatedAt } from '../../db/columns';
import { staff } from '../staff/staff.schema';

/**
 * Help desk tickets (PRD §5.34; decision DEC-13: handled inside the product by the super admin).
 * TKT-1001… numbers; comments thread; status open → in_progress / planned → resolved.
 */
export const TICKET_CATEGORIES = ['wrong_entry', 'member_correction', 'login_access', 'report_mismatch', 'other'] as const;
export const TICKET_STATUSES = ['open', 'in_progress', 'planned', 'resolved'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const tickets = pgTable(
  'tickets',
  {
    id: id(),
    ticketNo: text().notNull().unique(), // TKT-1043
    seq: integer().notNull().unique(),
    category: text().$type<(typeof TICKET_CATEGORIES)[number]>().notNull(),
    subject: text().notNull(),
    ref: text(), // transaction / member ID the ticket is about
    details: text().notNull(),
    status: text().$type<TicketStatus>().notNull().default('open'),
    raisedByStaffId: uuid()
      .notNull()
      .references(() => staff.id),
    assignedToStaffId: uuid().references(() => staff.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    resolvedAt: tstz(),
  },
  (t) => [
    check('tickets_category_chk', oneOf(t.category, TICKET_CATEGORIES)),
    check('tickets_status_chk', oneOf(t.status, TICKET_STATUSES)),
    index('tickets_raiser_idx').on(t.raisedByStaffId, t.createdAt),
    index('tickets_status_idx').on(t.status, t.updatedAt),
  ],
);

export const ticketComments = pgTable(
  'ticket_comments',
  {
    id: id(),
    ticketId: uuid()
      .notNull()
      .references(() => tickets.id, { onDelete: 'cascade' }),
    staffId: uuid()
      .notNull()
      .references(() => staff.id),
    body: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('ticket_comments_ticket_idx').on(t.ticketId, t.createdAt)],
);
