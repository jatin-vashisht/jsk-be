import { Controller, Get, Inject, Injectable, Module, Query, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { sql, type SQL } from 'drizzle-orm';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { RequirePermissions } from '../../common/auth/decorators';
import { Clock } from '../../common/clock';
import { toCsv } from '../../common/csv';
import { addDays, formatDateTime, isRealDate } from '../../common/dates';
import { DB, type Db } from '../../db/db.module';
import { ROLES } from '../access/permissions';
import { actionText, moduleLabel } from './audit-text';

/** Audit Log screen (PRD §5.28, §11): read, filter, export. Writing is AuditService (since module 1). */
const date = z.string().refine(isRealDate, 'Pick a date').optional();
const filters = {
  q: z.string().trim().max(100).optional().describe('Person, action or record'),
  module: z.string().trim().max(30).optional().describe('auth, staff, settings, members, accounts, cash, limits, loans, daybook, files, reports, helpdesk'),
  from: date,
  to: date,
  otp: z.enum(['true', 'false']).optional().describe('true = only entries confirmed with a code'),
};
export class AuditQueryDto extends createZodDto(
  z.object({ ...filters, page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().refine((v) => [10, 25, 50, 100].includes(v), 'Pick 10, 25, 50 or 100').default(25) }),
) {}
export class AuditExportQueryDto extends createZodDto(z.object(filters)) {}
type Filters = { q?: string; module?: string; from?: string; to?: string; otp?: 'true' | 'false' };

const entry = z.object({
  id: z.uuid(),
  at: z.string().describe('12 Nov 2026, 4:05 PM'),
  atIso: z.string(),
  who: z.object({ name: z.string(), role: z.string().nullable(), type: z.string() }),
  action: z.string().describe('What happened, in words'),
  code: z.string().describe('The action code (auth.login.succeeded…)'),
  record: z.string().nullable().describe('STF-009, LN-2026-0148, SB-0931, 2026-11-12…'),
  module: z.string().describe('Module label'),
  moduleCode: z.string(),
  otp: z.boolean(),
  device: z.string().nullable().describe('IP address'),
  reason: z.string().nullable(),
});
export class AuditListDto extends createZodDto(
  z.object({ items: z.array(entry), total: z.number().int(), page: z.number().int(), pageSize: z.number().int(), modules: z.array(z.object({ code: z.string(), label: z.string() })) }),
) {}

type Row = { id: string; at: Date; actor_type: string; actor_name: string | null; actor_role: string | null; action: string; module: string; record_type: string | null; record_id: string | null; otp_verified: boolean; ip: string | null; after: unknown; reason: string | null };
const ROLE_NAME = Object.fromEntries(ROLES.map((r) => [r.code, r.name]));
const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
const EXPORT_MAX = 50_000;

@Injectable()
export class AuditLogService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
  ) {}

  private where(f: Filters): SQL {
    const parts: SQL[] = [sql`true`];
    if (f.module) parts.push(sql`a.module = ${f.module}`);
    if (f.from) parts.push(sql`a.at >= (${f.from}::date)::timestamp at time zone ${this.clock.timeZone}`);
    if (f.to) parts.push(sql`a.at < (${addDays(f.to, 1)}::date)::timestamp at time zone ${this.clock.timeZone}`);
    if (f.otp === 'true') parts.push(sql`a.otp_verified`);
    if (f.q) {
      const q = like(f.q);
      parts.push(sql`(a.actor_name ilike ${q} or a.action ilike ${q} or a.record_id ilike ${q} or a.reason ilike ${q} or a.after::text ilike ${q})`);
    }
    return sql.join(parts, sql` and `);
  }

  private view(r: Row) {
    return {
      id: r.id,
      at: formatDateTime(new Date(r.at), this.clock.timeZone),
      atIso: new Date(r.at).toISOString(),
      who: { name: r.actor_name ?? (r.actor_type === 'system' ? 'System' : 'Unknown'), role: r.actor_role ? (ROLE_NAME[r.actor_role] ?? r.actor_role) : null, type: r.actor_type },
      action: actionText(r.action, r.after, r.reason),
      code: r.action,
      record: r.record_id,
      module: moduleLabel(r.module),
      moduleCode: r.module,
      otp: r.otp_verified,
      device: r.ip,
      reason: r.reason,
    };
  }

  private select(where: SQL, limit: number, offset: number) {
    return this.db.execute<Row>(sql`
      select a.id, a.at, a.actor_type, a.actor_name, a.actor_role, a.action, a.module, a.record_type, a.record_id, a.otp_verified, a.ip, a.after, a.reason
      from audit_log a where ${where} order by a.at desc, a.id desc limit ${limit} offset ${offset}`);
  }

  async list(f: Filters & { page: number; pageSize: number }) {
    const where = this.where(f);
    const [{ rows }, count, mods] = await Promise.all([
      this.select(where, f.pageSize, (f.page - 1) * f.pageSize),
      this.db.execute<{ n: string }>(sql`select count(*) as n from audit_log a where ${where}`),
      this.db.execute<{ module: string }>(sql`select distinct module from audit_log order by module`),
    ]);
    return {
      items: rows.map((r) => this.view(r)),
      total: Number(count.rows[0].n),
      page: f.page,
      pageSize: f.pageSize,
      modules: mods.rows.map((m) => ({ code: m.module, label: moduleLabel(m.module) })),
    };
  }

  async exportCsv(f: Filters) {
    const { rows } = await this.select(this.where(f), EXPORT_MAX, 0);
    return {
      filename: `audit-log-${this.clock.today()}.csv`,
      csv: toCsv([
        ['When', 'Who', 'Role', 'Action', 'Record', 'Module', 'OTP', 'Device', 'Reason', 'Code'],
        ...rows.map((r) => this.view(r)).map((e) => [e.at, e.who.name, e.who.role, e.action, e.record, e.module, e.otp ? 'Verified' : '', e.device, e.reason, e.code]),
      ]),
    };
  }
}

/** Audit Log (PRD §5.28). Super admin only by default (`audit.view`). */
@ApiTags('Audit')
@ApiCookieAuth()
@Controller('audit')
export class AuditLogController {
  constructor(@Inject(AuditLogService) private readonly log: AuditLogService) {}

  @Get()
  @RequirePermissions('audit.view')
  @ApiOperation({ summary: 'Every change, approval, sign-in and export, newest first; search and filters' })
  @ApiOkResponse({ type: AuditListDto })
  list(@Query() q: AuditQueryDto) {
    return this.log.list(q);
  }

  @Get('export.csv')
  @RequirePermissions('audit.view')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'The filtered log as CSV (up to 50,000 rows); the export itself is logged' })
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV file' })
  async exportCsv(@Query() q: AuditExportQueryDto, @Res({ passthrough: true }) res: Response) {
    const { filename, csv } = await this.log.exportCsv(q);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return csv;
  }
}

@Module({ controllers: [AuditLogController], providers: [AuditLogService] })
export class AuditLogModule {}
