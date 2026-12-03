import { Controller, Get, HttpCode, Inject, Post, Query, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequirePermissions } from '../../common/auth/decorators';
import { requestMeta } from '../../common/request-meta';
import { GuarantorsDto, GuarantorsQueryDto, GuarantorStatsDto, NotifiedDto, RecoveryDto, RepaymentsDto, RepaymentsQueryDto } from './loans.dto';
import { LoanListsService } from './loan-lists.service';

/** Repayments (PRD §5.21) · view: repayments.view. */
@ApiTags('Loans')
@ApiCookieAuth()
@Controller('repayments')
export class RepaymentsController {
  constructor(@Inject(LoanListsService) private readonly lists: LoanListsService) {}

  @Get()
  @RequirePermissions('repayments.view')
  @ApiOperation({ summary: 'EMIs due this month, overdue, or received this month; search by loan, borrower or member ID' })
  @ApiOkResponse({ type: RepaymentsDto })
  list(@Query() q: RepaymentsQueryDto) {
    return this.lists.repayments(q.tab, q.q);
  }

  @Get('export.csv')
  @RequirePermissions('repayments.view')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'The tab as CSV (repayments-overdue-2026-12.csv)' })
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV file' })
  async exportCsv(@Query() q: RepaymentsQueryDto, @Res({ passthrough: true }) res: Response) {
    const { filename, csv } = await this.lists.repaymentsCsv(q.tab, q.q);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return csv;
  }
}

/** Guarantors register (PRD §5.11) · view: loans.view · notify: loans.edit. */
@ApiTags('Loans')
@ApiCookieAuth()
@Controller('guarantors')
export class GuarantorsController {
  constructor(@Inject(LoanListsService) private readonly lists: LoanListsService) {}

  @Get()
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'Members standing as guarantor: guarantees in use, funds blocked, worst loan status, last notice' })
  @ApiOkResponse({ type: GuarantorsDto })
  list(@Query() q: GuarantorsQueryDto) {
    return this.lists.guarantors(q.tab, q.scheme, q.q);
  }

  @Get('stats')
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'KPIs: guarantors, running guarantees, funds blocked, to notify' })
  @ApiOkResponse({ type: GuarantorStatsDto })
  stats() {
    return this.lists.guarantorStats();
  }

  @Post('notify')
  @HttpCode(200)
  @RequirePermissions('loans.edit')
  @ApiOperation({ summary: 'Notify all: a notice to each guarantor of an NPA loan not yet told (letters for now; SMS later)' })
  @ApiOkResponse({ type: NotifiedDto })
  notify(@CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.lists.notify(auth, requestMeta(req, auth.sessionId));
  }
}

/** Recovery list (PRD §5.22) · view: repayments.view (recovery agents included). */
@ApiTags('Loans')
@ApiCookieAuth()
@Controller('recovery')
export class RecoveryController {
  constructor(@Inject(LoanListsService) private readonly lists: LoanListsService) {}

  @Get()
  @RequirePermissions('repayments.view')
  @ApiOperation({ summary: 'Running loans with an overdue EMI, oldest first, with borrower and guarantor contacts' })
  @ApiOkResponse({ type: RecoveryDto })
  list() {
    return this.lists.recovery();
  }
}
