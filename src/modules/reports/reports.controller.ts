import { Body, Controller, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequirePermissions } from '../../common/auth/decorators';
import { requestMeta } from '../../common/request-meta';
import { CatalogueDto, CodeParamDto, HistoryDto, HistoryQueryDto, LoanLedgerDto, LoanLedgerQueryDto, RunDto, RunReportDto } from './reports.dto';
import { ReportsService } from './reports.service';

/**
 * Reports (PRD §5.26, decision DEC-12): the library with "Last run", generating a report as CSV
 * (stored in FileStorage → S3 `exports/`, recorded and audited), and the export history. Downloads
 * go through GET /files/:id/content (also logged). View and run: reports.view.
 */
@ApiTags('Reports')
@ApiCookieAuth()
@Controller('reports')
export class ReportsController {
  constructor(@Inject(ReportsService) private readonly reports: ReportsService) {}

  @Get()
  @RequirePermissions('reports.view')
  @ApiOperation({ summary: 'The report library: 16 reports by category, where each opens, what its download asks for, and the last run' })
  @ApiOkResponse({ type: CatalogueDto })
  catalogue() {
    return this.reports.catalogue();
  }

  @Get('loan-ledger')
  @RequirePermissions('reports.view')
  @ApiOperation({ summary: 'Loan ledger page: every issued loan with principal, part-payments, interest and late fees received, top-ups and the outstanding' })
  @ApiOkResponse({ type: LoanLedgerDto })
  loanLedger(@Query() q: LoanLedgerQueryDto) {
    return this.reports.loanLedgerRows(q.scheme);
  }

  @Get('runs')
  @RequirePermissions('reports.view')
  @ApiOperation({ summary: 'Export history: who generated which report, when, with what, and the file' })
  @ApiOkResponse({ type: HistoryDto })
  history(@Query() q: HistoryQueryDto) {
    return this.reports.history(q.code, q.page, q.pageSize);
  }

  @Post(':code/runs')
  @RequirePermissions('reports.view')
  @ApiOperation({ summary: 'Generate a report as CSV now (stored, recorded in the history and the audit log); returns the file to download' })
  @ApiCreatedResponse({ type: RunDto })
  run(@Param() p: CodeParamDto, @Body() body: RunReportDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.reports.run(p.code, body, auth, requestMeta(req, auth.sessionId));
  }
}
