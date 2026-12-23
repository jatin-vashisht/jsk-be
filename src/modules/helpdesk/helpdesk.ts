import { Body, Controller, Get, HttpCode, Inject, Injectable, Module, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth } from '../../common/auth/decorators';
import { Clock } from '../../common/clock';
import { formatDateTime } from '../../common/dates';
import { Errors } from '../../common/errors';
import { requestMeta, type RequestMeta } from '../../common/request-meta';
import { DB, type Db } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { Notify } from '../notifications/notify';
import { staff } from '../staff/staff.schema';
import { TICKET_CATEGORIES, TICKET_STATUSES, ticketComments, tickets, type TicketStatus } from './helpdesk.schema';

/** Help & support (PRD §5.34, decision DEC-13). Anyone raises tickets; the super admin answers them. */
export const CATEGORY_LABEL: Record<(typeof TICKET_CATEGORIES)[number], string> = {
  wrong_entry: 'Wrong entry / reversal',
  member_correction: 'Member data correction',
  login_access: 'Login or access',
  report_mismatch: 'Report not matching',
  other: 'Something else',
};
export const STATUS_LABEL: Record<TicketStatus, string> = { open: 'Open', in_progress: 'In progress', planned: 'Planned', resolved: 'Resolved' };
/** A 12-digit number in the text (optionally grouped 4-4-4): looks like an Aadhaar number. */
export const AADHAAR_LIKE = /(?<!\d)[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/;
const noAadhaar = (v: string) => !AADHAAR_LIKE.test(v);
const AADHAAR_MSG = "Don't include Aadhaar numbers: remove the 12-digit number";

export class NewTicketDto extends createZodDto(
  z.object({
    category: z.enum(TICKET_CATEGORIES, { error: 'Choose a category' }).describe(TICKET_CATEGORIES.map((c) => `${c} = ${CATEGORY_LABEL[c]}`).join(' · ')),
    subject: z.string({ error: 'Add a subject' }).trim().min(3, 'Add a subject').max(120, 'Keep it under 120 characters').refine(noAadhaar, AADHAAR_MSG),
    ref: z.string().trim().max(40, 'Keep it under 40 characters').optional().describe('Transaction / member ID'),
    details: z.string({ error: 'Describe the problem (at least 20 characters)' }).trim().min(20, 'Describe the problem (at least 20 characters)').max(2000, 'Keep it under 2,000 characters').refine(noAadhaar, AADHAAR_MSG),
  }),
) {}
export class CommentDto extends createZodDto(
  z.object({ body: z.string({ error: 'Write a reply' }).trim().min(2, 'Write a reply').max(2000, 'Keep it under 2,000 characters').refine(noAadhaar, AADHAAR_MSG) }),
) {}
export class StatusDto extends createZodDto(z.object({ status: z.enum(TICKET_STATUSES, { error: 'Pick a status' }), comment: z.string().trim().max(2000).optional() })) {}
export class TicketNoDto extends createZodDto(z.object({ no: z.string().trim().toUpperCase().regex(/^TKT-\d+$/, 'Ticket numbers look like TKT-1043') })) {}
export class TicketsQueryDto extends createZodDto(
  z.object({ status: z.enum(['all', 'open', ...TICKET_STATUSES]).default('all').describe('open = everything not resolved'), mine: z.enum(['true', 'false']).optional().describe('Super admin: only tickets you raised') }),
) {}

const person = z.object({ staffNo: z.string(), fullName: z.string() });
const ticketSchema = z.object({
  ticketNo: z.string(),
  category: z.enum(TICKET_CATEGORIES),
  categoryLabel: z.string(),
  subject: z.string(),
  ref: z.string().nullable(),
  details: z.string(),
  status: z.enum(TICKET_STATUSES),
  statusLabel: z.string(),
  raisedBy: person,
  createdAt: z.string(),
  updated: z.string().describe('12 Nov 2026, 4:05 PM'),
  comments: z.number().int(),
});
export class TicketDto extends createZodDto(ticketSchema) {}
export class TicketListDto extends createZodDto(z.object({ items: z.array(ticketSchema), counts: z.object({ open: z.number().int(), resolved: z.number().int() }), canManage: z.boolean() })) {}
export class TicketDetailDto extends createZodDto(
  ticketSchema.extend({ thread: z.array(z.object({ by: person, body: z.string(), at: z.string(), staffSide: z.boolean().describe('Written by the super admin') })), canManage: z.boolean() }),
) {}

type Row = typeof tickets.$inferSelect & { staff_no: string; full_name: string; comments: number };

@Injectable()
export class HelpdeskService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(Notify) private readonly notify: Notify,
  ) {}

  private manages = (auth: AuthContext) => auth.permissions.has('superadmin');

  private actor(auth: AuthContext) {
    return { type: 'staff' as const, id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleCode };
  }

  private view(r: Row) {
    return {
      ticketNo: r.ticketNo,
      category: r.category,
      categoryLabel: CATEGORY_LABEL[r.category],
      subject: r.subject,
      ref: r.ref,
      details: r.details,
      status: r.status,
      statusLabel: STATUS_LABEL[r.status],
      raisedBy: { staffNo: r.staff_no, fullName: r.full_name },
      createdAt: r.createdAt.toISOString(),
      updated: formatDateTime(r.updatedAt, this.clock.timeZone),
      comments: Number(r.comments),
    };
  }

  private async rows(where: SQL | undefined) {
    return (await this.db
      .select({
        t: tickets,
        staff_no: staff.staffNo,
        full_name: staff.fullName,
        comments: sql<number>`(select count(*) from ticket_comments c where c.ticket_id = ${tickets.id})`,
      })
      .from(tickets)
      .innerJoin(staff, eq(staff.id, tickets.raisedByStaffId))
      .where(where)
      .orderBy(desc(tickets.updatedAt))
      .then((rs) => rs.map((r) => ({ ...r.t, staff_no: r.staff_no, full_name: r.full_name, comments: r.comments })))) as Row[];
  }

  async list(auth: AuthContext, q: { status: string; mine?: 'true' | 'false' }) {
    const own = !this.manages(auth) || q.mine === 'true' ? eq(tickets.raisedByStaffId, auth.staff.id) : undefined;
    const status = q.status === 'all' ? undefined : q.status === 'open' ? sql`${tickets.status} <> 'resolved'` : eq(tickets.status, q.status as TicketStatus);
    const [items, all] = await Promise.all([this.rows(and(own, status)), this.rows(own)]);
    return { items: items.map((r) => this.view(r)), counts: { open: all.filter((r) => r.status !== 'resolved').length, resolved: all.filter((r) => r.status === 'resolved').length }, canManage: this.manages(auth) };
  }

  private async one(no: string, auth: AuthContext) {
    const [r] = await this.rows(eq(tickets.ticketNo, no));
    if (!r || (!this.manages(auth) && r.raisedByStaffId !== auth.staff.id)) throw Errors.notFound('Ticket');
    return r;
  }

  async detail(no: string, auth: AuthContext) {
    const r = await this.one(no, auth);
    const thread = await this.db
      .select({ body: ticketComments.body, at: ticketComments.createdAt, staffNo: staff.staffNo, fullName: staff.fullName, role: staff.roleCode })
      .from(ticketComments)
      .innerJoin(staff, eq(staff.id, ticketComments.staffId))
      .where(eq(ticketComments.ticketId, r.id))
      .orderBy(asc(ticketComments.createdAt), asc(ticketComments.id));
    const tz = this.clock.timeZone;
    return {
      ...this.view(r),
      thread: thread.map((c) => ({ by: { staffNo: c.staffNo, fullName: c.fullName }, body: c.body, at: formatDateTime(c.at, tz), staffSide: c.role === 'SUPER_ADMIN' })),
      canManage: this.manages(auth),
    };
  }

  async create(input: { category: (typeof TICKET_CATEGORIES)[number]; subject: string; ref?: string; details: string }, auth: AuthContext, meta: RequestMeta) {
    const no = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('tickets.number'))`);
      const { rows } = await tx.execute<{ n: number | null }>(sql`select max(seq) as n from tickets`);
      const seq = Number(rows[0].n ?? 1000) + 1;
      const ticketNo = `TKT-${seq}`;
      const now = this.clock.now();
      await tx.insert(tickets).values({ ticketNo, seq, category: input.category, subject: input.subject, ref: input.ref || null, details: input.details, raisedByStaffId: auth.staff.id, createdAt: now, updatedAt: now });
      await this.audit.record({ action: 'ticket.raised', module: 'helpdesk', actor: this.actor(auth), record: { type: 'ticket', id: ticketNo }, after: { category: input.category, subject: input.subject, ref: input.ref ?? null }, request: meta }, tx);
      if (!this.manages(auth)) await this.notify.emit(tx, { type: 'ticket.raised', ticketNo, subject: input.subject, category: CATEGORY_LABEL[input.category], byName: auth.staff.fullName });
      return ticketNo;
    });
    return this.detail(no, auth);
  }

  async comment(no: string, body: string, auth: AuthContext, meta: RequestMeta) {
    const r = await this.one(no, auth);
    await this.db.transaction(async (tx) => {
      const now = this.clock.now();
      await tx.insert(ticketComments).values({ ticketId: r.id, staffId: auth.staff.id, body, createdAt: now });
      // A reply from the raiser reopens a resolved ticket.
      const status: TicketStatus = r.status === 'resolved' && r.raisedByStaffId === auth.staff.id ? 'open' : r.status;
      await tx.update(tickets).set({ updatedAt: now, status, resolvedAt: status === 'resolved' ? r.resolvedAt : null }).where(eq(tickets.id, r.id));
      await this.audit.record({ action: 'ticket.commented', module: 'helpdesk', actor: this.actor(auth), record: { type: 'ticket', id: r.ticketNo }, request: meta }, tx);
      if (r.raisedByStaffId !== auth.staff.id) {
        await this.notify.emit(tx, { type: 'ticket.updated', ticketNo: r.ticketNo, subject: r.subject, status: STATUS_LABEL[status], toStaffId: r.raisedByStaffId, byName: auth.staff.fullName, comment: body.slice(0, 140) });
      } else {
        await this.notify.emit(tx, { type: 'ticket.raised', ticketNo: r.ticketNo, subject: `Reply: ${r.subject}`, category: CATEGORY_LABEL[r.category], byName: auth.staff.fullName });
      }
    });
    return this.detail(no, auth);
  }

  async setStatus(no: string, input: { status: TicketStatus; comment?: string }, auth: AuthContext, meta: RequestMeta) {
    if (!this.manages(auth)) throw Errors.forbidden('Only the super admin can change a ticket’s status.');
    const r = await this.one(no, auth);
    await this.db.transaction(async (tx) => {
      const now = this.clock.now();
      if (input.comment) await tx.insert(ticketComments).values({ ticketId: r.id, staffId: auth.staff.id, body: input.comment, createdAt: now });
      await tx.update(tickets).set({ status: input.status, updatedAt: now, resolvedAt: input.status === 'resolved' ? now : null, assignedToStaffId: auth.staff.id }).where(eq(tickets.id, r.id));
      await this.audit.record(
        { action: 'ticket.status_changed', module: 'helpdesk', actor: this.actor(auth), record: { type: 'ticket', id: r.ticketNo }, before: { status: r.status }, after: { status: input.status, statusLabel: STATUS_LABEL[input.status] }, request: meta },
        tx,
      );
      if (r.raisedByStaffId !== auth.staff.id) {
        await this.notify.emit(tx, { type: 'ticket.updated', ticketNo: r.ticketNo, subject: r.subject, status: STATUS_LABEL[input.status], toStaffId: r.raisedByStaffId, byName: auth.staff.fullName, comment: input.comment ?? null });
      }
    });
    return this.detail(no, auth);
  }
}

@ApiTags('Help desk')
@ApiCookieAuth()
@Controller('tickets')
export class HelpdeskController {
  constructor(@Inject(HelpdeskService) private readonly desk: HelpdeskService) {}

  @Get()
  @ApiOperation({ summary: 'My tickets (the super admin sees everyone’s)' })
  @ApiOkResponse({ type: TicketListDto })
  list(@Query() q: TicketsQueryDto, @CurrentAuth() auth: AuthContext) {
    return this.desk.list(auth, q);
  }

  @Post()
  @ApiOperation({ summary: 'Raise a ticket (New ticket dialog); the super admin is notified' })
  @ApiCreatedResponse({ type: TicketDetailDto })
  create(@Body() body: NewTicketDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.desk.create(body, auth, requestMeta(req, auth.sessionId));
  }

  @Get(':no')
  @ApiOperation({ summary: 'A ticket with its replies (the raiser or the super admin)' })
  @ApiOkResponse({ type: TicketDetailDto })
  detail(@Param() p: TicketNoDto, @CurrentAuth() auth: AuthContext) {
    return this.desk.detail(p.no, auth);
  }

  @Post(':no/comments')
  @HttpCode(201)
  @ApiOperation({ summary: 'Reply (the other side is notified; the raiser replying reopens a resolved ticket)' })
  @ApiCreatedResponse({ type: TicketDetailDto })
  comment(@Param() p: TicketNoDto, @Body() body: CommentDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.desk.comment(p.no, body.body, auth, requestMeta(req, auth.sessionId));
  }

  @Patch(':no')
  @ApiOperation({ summary: 'Super admin: set In progress / Planned / Resolved (with an optional reply); the raiser is notified' })
  @ApiOkResponse({ type: TicketDetailDto })
  status(@Param() p: TicketNoDto, @Body() body: StatusDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.desk.setStatus(p.no, body, auth, requestMeta(req, auth.sessionId));
  }
}

@Module({ controllers: [HelpdeskController], providers: [HelpdeskService] })
export class HelpdeskModule {}
