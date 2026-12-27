import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequirePermissions } from '../../common/auth/decorators';
import { requestMeta } from '../../common/request-meta';
import {
  PartPaymentDto,
  PartPaymentQueryDto,
  PartPaymentReceiptDto,
  PartPaymentScreenDto,
  TopUpApproveDto,
  TopUpApprovedDto,
  TopUpCancelledDto,
  TopUpQueryDto,
  TopUpRequestDto,
  TopUpRequestedDto,
  TopUpScreenDto,
} from './loan-changes.dto';
import { LoanChangesService } from './loan-changes.service';

/**
 * Changes to a running loan (upstream frontend Dec 2026). Part-payment: repayments.create + cash.post.
 * Top-up: requested with loans.create; approved by the super admin with an approval code (`loan.top_up`).
 */
@ApiTags('Loans')
@ApiCookieAuth()
@Controller('loans')
export class LoanChangesController {
  constructor(@Inject(LoanChangesService) private readonly changes: LoanChangesService) {}

  @Get(':loanNo/part-payment')
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'Part-payment screen: outstanding, EMI, months left; with an amount, both choices (lower EMI / shorter loan) and the interest saved' })
  @ApiOkResponse({ type: PartPaymentScreenDto })
  partPaymentScreen(@Param('loanNo') loanNo: string, @Query() q: PartPaymentQueryDto) {
    return this.changes.partPaymentScreen(loanNo, q.amountPaise);
  }

  @Post(':loanNo/part-payments')
  @RequirePermissions('repayments.create', 'cash.post')
  @ApiOperation({ summary: 'Take a part-payment of principal (no charge): the unpaid EMIs are worked out again; the whole outstanding closes the loan' })
  @ApiCreatedResponse({ type: PartPaymentReceiptDto })
  partPayment(@Param('loanNo') loanNo: string, @Body() body: PartPaymentDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.changes.takePartPayment(loanNo, body, auth, requestMeta(req, auth.sessionId));
  }

  @Get(':loanNo/top-up')
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'Top-up screen: the limit, tenures, EMI days, the pending request, guarantors’ free funds; with an amount, the quote and the extra blocks' })
  @ApiOkResponse({ type: TopUpScreenDto })
  topUpScreen(@Param('loanNo') loanNo: string, @Query() q: TopUpQueryDto) {
    return this.changes.topUpScreen(loanNo, q);
  }

  @Post(':loanNo/top-ups')
  @RequirePermissions('loans.create')
  @ApiOperation({ summary: 'Ask the super admin to approve a top-up (replaces a pending one). Nothing is blocked or paid until it is approved' })
  @ApiCreatedResponse({ type: TopUpRequestedDto })
  requestTopUp(@Param('loanNo') loanNo: string, @Body() body: TopUpRequestDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.changes.requestTopUp(loanNo, body, auth, requestMeta(req, auth.sessionId));
  }

  @Post(':loanNo/top-ups/:ref/cancel')
  @HttpCode(200)
  @RequirePermissions('loans.create')
  @ApiOperation({ summary: 'Withdraw a pending top-up' })
  @ApiOkResponse({ type: TopUpCancelledDto })
  cancelTopUp(@Param('loanNo') loanNo: string, @Param('ref') ref: string, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.changes.cancelTopUp(loanNo, ref, auth, requestMeta(req, auth.sessionId));
  }

  @Post(':loanNo/top-ups/:ref/approve')
  @HttpCode(200)
  @RequirePermissions('loans.view')
  @ApiOperation({ summary: 'Super admin: approve a top-up with the approval code — blocks the guarantors’ extra 20%, pays the top-up less the fee into savings, new schedule' })
  @ApiOkResponse({ type: TopUpApprovedDto })
  approveTopUp(@Param('loanNo') loanNo: string, @Param('ref') ref: string, @Body() body: TopUpApproveDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.changes.approveTopUp(loanNo, ref, body, auth, requestMeta(req, auth.sessionId));
  }
}
