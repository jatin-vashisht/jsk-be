import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequirePermissions } from '../../common/auth/decorators';
import { requestMeta } from '../../common/request-meta';
import {
  ApplyDto,
  ApprovedDto,
  ApproveDto,
  BlockedDto,
  BlockOptionsDto,
  BlocksDto,
  CollectEmiDto,
  EmiReceiptDto,
  ForeclosureQuoteDto,
  ForecloseDto,
  EligibilityDto,
  GuarantorCheckDto,
  GuarantorCheckQueryDto,
  IssuedDto,
  IssueDto,
  LoanDetailDto,
  LoanDueDto,
  LoanFormOptionsDto,
  LoanListDto,
  LoanListQueryDto,
  LoanSavedDto,
  LoanStatsDto,
  LoanTransactionsDto,
  RejectDto,
  RejectedDto,
} from './loans.dto';
import { LoanServicingService } from './loan-servicing.service';
import { LoansReadService } from './loans-read.service';
import { LoansService } from './loans.service';

/**
 * Loans (PRD §5.12–5.17, §6.4). View: loans.view · apply and block funds: loans.create · approve /
 * reject: loans.approve (+ approval code) · issue: loans.view + cash.post · EMIs and foreclosure:
 * repayments.create + cash.post.
 */
@ApiTags('Loans')
@ApiCookieAuth()
@Controller('loans')
export class LoansController {
  constructor(
    @Inject(LoansService) private readonly loans: LoansService,
    @Inject(LoansReadService) private readonly read: LoansReadService,
    @Inject(LoanServicingService) private readonly servicing: LoanServicingService,
  ) {}

  @Get()
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'Loan register: tabs, scheme / issued filters, search' })
  @ApiOkResponse({ type: LoanListDto })
  list(@Query() q: LoanListQueryDto) {
    return this.read.list(q);
  }

  @Get('stats')
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'KPIs: outstanding, pending approval, ready to issue, overdue; portfolio health' })
  @ApiOkResponse({ type: LoanStatsDto })
  stats() {
    return this.read.stats();
  }

  @Get('export.csv')
  @RequirePermissions('loans.view')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'The filtered register as CSV, every row (loans-2026-11-12.csv)' })
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV file' })
  async exportCsv(@Query() q: LoanListQueryDto, @Res({ passthrough: true }) res: Response) {
    const { filename, csv } = await this.read.exportCsv(q);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return csv;
  }

  @Get('form-options')
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'New loan form: schemes (rate, maximum, tenures, guarantors), EMI days, fee, share and guarantor rules' })
  @ApiOkResponse({ type: LoanFormOptionsDto })
  formOptions() {
    return this.loans.formOptions();
  }

  @Get('eligibility/:memberNo')
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'Borrower card: status, KYC, deposits, shares, running loan, eligible up to, problems' })
  @ApiOkResponse({ type: EligibilityDto })
  eligibility(@Param('memberNo') memberNo: string) {
    return this.loans.eligibility(memberNo);
  }

  @Get('guarantor-check/:memberNo')
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'Guarantor card: guarantees in use, free deposits, the block needed, eligible or why not' })
  @ApiOkResponse({ type: GuarantorCheckDto })
  guarantorCheck(@Param('memberNo') memberNo: string, @Query() q: GuarantorCheckQueryDto) {
    return this.loans.guarantorCheck(memberNo, q.borrower, q.amountPaise, q.loanNo);
  }

  @Post()
  @RequirePermissions('loans.create')
  @ApiOperation({ summary: 'New loan: save a draft (gets its number) or submit (checked; waits for guarantor funds)' })
  @ApiCreatedResponse({ type: LoanSavedDto })
  create(@Body() body: ApplyDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.loans.create(body, auth, requestMeta(req, auth.sessionId));
  }

  @Get(':loanNo')
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'Loan details: terms, stage, guarantors and blocks, schedule (projected before issue), activity' })
  @ApiOkResponse({ type: LoanDetailDto })
  detail(@Param('loanNo') loanNo: string) {
    return this.read.detail(loanNo);
  }

  @Patch(':loanNo')
  @RequirePermissions('loans.create')
  @ApiOperation({ summary: 'Change a draft, or submit it' })
  @ApiOkResponse({ type: LoanSavedDto })
  update(@Param('loanNo') loanNo: string, @Body() body: ApplyDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.loans.update(loanNo, body, auth, requestMeta(req, auth.sessionId));
  }

  @Get(':loanNo/block-options')
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'Block funds screen: each guarantor, the amount to block and their accounts with what is free' })
  @ApiOkResponse({ type: BlockOptionsDto })
  blockOptions(@Param('loanNo') loanNo: string) {
    return this.loans.blockOptions(loanNo);
  }

  @Post(':loanNo/blocks')
  @HttpCode(200)
  @RequirePermissions('loans.create')
  @ApiOperation({ summary: "Block each guarantor's share (20%) from the accounts they chose, and send for approval" })
  @ApiOkResponse({ type: BlockedDto })
  block(@Param('loanNo') loanNo: string, @Body() body: BlocksDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.loans.block(loanNo, body, auth, requestMeta(req, auth.sessionId));
  }

  @Post(':loanNo/approve')
  @HttpCode(200)
  @RequirePermissions('loans.approve')
  @ApiOperation({ summary: 'Approve with the approver’s code (POST /approvals/challenges {action: "loan.approve"}) → ready to issue' })
  @ApiOkResponse({ type: ApprovedDto })
  approve(@Param('loanNo') loanNo: string, @Body() body: ApproveDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.loans.approve(loanNo, body, auth, requestMeta(req, auth.sessionId));
  }

  @Post(':loanNo/reject')
  @HttpCode(200)
  @RequirePermissions('loans.approve')
  @ApiOperation({ summary: 'Reject with a reason: guarantor funds are released' })
  @ApiOkResponse({ type: RejectedDto })
  reject(@Param('loanNo') loanNo: string, @Body() body: RejectDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.loans.reject(loanNo, body.reason, auth, requestMeta(req, auth.sessionId));
  }

  @Post(':loanNo/issue')
  @HttpCode(200)
  @RequirePermissions('loans.view', 'cash.post')
  @ApiOperation({ summary: 'Issue: pay out to savings, by NEFT or cash (fee and shares deducted); the schedule is fixed' })
  @ApiOkResponse({ type: IssuedDto })
  issue(@Param('loanNo') loanNo: string, @Body() body: IssueDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.loans.issue(loanNo, body, auth, requestMeta(req, auth.sessionId));
  }

  @Get(':loanNo/due')
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'Collect EMI: the next EMI, what is overdue, late fees, and the most that can be paid' })
  @ApiOkResponse({ type: LoanDueDto })
  due(@Param('loanNo') loanNo: string) {
    return this.servicing.due(loanNo);
  }

  @Post(':loanNo/emis')
  @RequirePermissions('repayments.create', 'cash.post')
  @ApiOperation({ summary: 'Collect an EMI (or part): late fee, then interest, then principal, oldest first; repaying everything closes the loan' })
  @ApiCreatedResponse({ type: EmiReceiptDto })
  collect(@Param('loanNo') loanNo: string, @Body() body: CollectEmiDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.servicing.collect(loanNo, body, auth, requestMeta(req, auth.sessionId));
  }

  @Get(':loanNo/foreclosure')
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'Payoff quote for today: outstanding principal, unpaid and accrued interest, late fees, charge' })
  @ApiOkResponse({ type: ForeclosureQuoteDto })
  foreclosureQuote(@Param('loanNo') loanNo: string) {
    return this.servicing.foreclosureQuote(loanNo);
  }

  @Post(':loanNo/foreclose')
  @RequirePermissions('repayments.create', 'cash.post')
  @ApiOperation({ summary: "Collect today's payoff and close the loan (status foreclosed); guarantor funds are released" })
  @ApiCreatedResponse({ type: EmiReceiptDto })
  foreclose(@Param('loanNo') loanNo: string, @Body() body: ForecloseDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.servicing.foreclose(loanNo, body, auth, requestMeta(req, auth.sessionId));
  }

  @Get(':loanNo/transactions')
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'Loan transactions, newest first: the issue and each EMI with its split and the balance after' })
  @ApiOkResponse({ type: LoanTransactionsDto })
  transactions(@Param('loanNo') loanNo: string) {
    return this.servicing.transactions(loanNo);
  }

  @Get(':loanNo/statement.csv')
  @RequirePermissions('loans.view')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'Loan statement as CSV (statement-LN-2026-0001-2026-12-05.csv)' })
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV file' })
  async statement(@Param('loanNo') loanNo: string, @Res({ passthrough: true }) res: Response) {
    const { filename, csv } = await this.servicing.statementCsv(loanNo);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return csv;
  }
}
