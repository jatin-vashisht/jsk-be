import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequirePermissions } from '../../common/auth/decorators';
import { requestMeta } from '../../common/request-meta';
import { ApproveDayDto, CountDto, DateParamDto, DayBookDto, DayBookQueryDto, ReopenDayDto } from './daybook.dto';
import { DayBookService } from './daybook.service';

/**
 * Day book (PRD §5.27) and day end (PRD §6.7, decision D12). View: reports.view · count the cash:
 * reports.view + cash.post · approve / reopen: super admin with an approval code
 * (POST /approvals/challenges {action: "daybook.approve" | "daybook.reopen", recordId: "2026-11-12"}).
 */
@ApiTags('Day book')
@ApiCookieAuth()
@Controller('day-book')
export class DayBookController {
  constructor(@Inject(DayBookService) private readonly days: DayBookService) {}

  @Get()
  @RequirePermissions('reports.view')
  @ApiOperation({ summary: 'Every voucher of a day with the cash position, totals by head, sign-off; filters by branch, staff, head or cash only' })
  @ApiOkResponse({ type: DayBookDto })
  get(@Query() q: DayBookQueryDto, @CurrentAuth() auth: AuthContext) {
    return this.days.get(q, auth);
  }

  @Get('export.csv')
  @RequirePermissions('reports.view')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'The filtered day book as CSV (day-book-2026-11-12.csv)' })
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV file' })
  async exportCsv(@Query() q: DayBookQueryDto, @CurrentAuth() auth: AuthContext, @Res({ passthrough: true }) res: Response) {
    const { filename, csv } = await this.days.exportCsv(q, auth);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return csv;
  }

  @Post(':date/count')
  @HttpCode(200)
  @RequirePermissions('reports.view', 'cash.post')
  @ApiOperation({ summary: 'Cashier: enter the cash counted at day end (again until approved); a difference needs a note' })
  @ApiOkResponse({ type: DayBookDto })
  count(@Param() p: DateParamDto, @Body() body: CountDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.days.count(p.date, body, auth, requestMeta(req, auth.sessionId));
  }

  @Post(':date/approve')
  @HttpCode(200)
  @RequirePermissions('superadmin')
  @ApiOperation({ summary: 'Super admin: approve with the code → the day is closed (no more postings to it)' })
  @ApiOkResponse({ type: DayBookDto })
  approve(@Param() p: DateParamDto, @Body() body: ApproveDayDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.days.approve(p.date, body, auth, requestMeta(req, auth.sessionId));
  }

  @Post(':date/reopen')
  @HttpCode(200)
  @RequirePermissions('superadmin')
  @ApiOperation({ summary: "Super admin: reopen today's closed day with a reason and a code; the cash must be counted again" })
  @ApiOkResponse({ type: DayBookDto })
  reopen(@Param() p: DateParamDto, @Body() body: ReopenDayDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.days.reopen(p.date, body, auth, requestMeta(req, auth.sessionId));
  }
}
