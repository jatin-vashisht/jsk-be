import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiAcceptedResponse, ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequireAnyPermission, RequirePermissions } from '../../common/auth/decorators';
import { requestMeta } from '../../common/request-meta';
import { ReceiptDto, RecordPaymentDto } from './cash.dto';
import { CorrectionsService } from './corrections.service';
import { CounterService } from './counter.service';
import {
  CountersignDto,
  DeclinedDto,
  DeclineDto,
  ReceiptCopyDto,
  RegisterExportQueryDto,
  RegisterQueryDto,
  ReversalDto,
  ReverseDto,
  TransactionDetailDto,
  TransactionListDto,
  TransactionStatsDto,
} from './register.dto';
import { TransactionsService } from './transactions.service';

/** Anyone who handles money sees the register: deposits, withdrawals or repayments (view). */
const VIEW = ['deposits.view', 'withdrawals.view', 'repayments.view'];

/**
 * Transactions (PRD §5.24, §5.25, §5.20). Record payment permissions depend on the request:
 * deposits.create / withdrawals.create, and cash.post for cash.
 */
@ApiTags('Transactions')
@ApiCookieAuth()
@Controller('transactions')
export class CashController {
  constructor(
    @Inject(CounterService) private readonly counter: CounterService,
    @Inject(TransactionsService) private readonly register: TransactionsService,
    @Inject(CorrectionsService) private readonly corrections: CorrectionsService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Post a deposit or withdrawal and get the receipt (savings, compulsory thrift, RD). Large withdrawals: 202, waiting for a countersign' })
  @ApiCreatedResponse({ type: ReceiptDto })
  @ApiAcceptedResponse({ type: ReceiptDto, description: 'Withdrawal above the society threshold: held, waiting for a countersign' })
  async record(@Body() body: RecordPaymentDto, @CurrentAuth() auth: AuthContext, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const r = await this.counter.record(body, auth, requestMeta(req, auth.sessionId));
    if (r.status === 'pending_countersign') res.status(202);
    return r;
  }

  @Get()
  @RequireAnyPermission(...VIEW)
  @ApiOperation({ summary: 'Transactions register: every entry newest first, with filters and the net of the filtered set' })
  @ApiOkResponse({ type: TransactionListDto })
  list(@Query() q: RegisterQueryDto) {
    return this.register.list(q);
  }

  @Get('stats')
  @RequireAnyPermission(...VIEW)
  @ApiOperation({ summary: 'KPI cards (last 30 days): collections, payouts, net inflow, needs attention' })
  @ApiOkResponse({ type: TransactionStatsDto })
  stats() {
    return this.register.stats();
  }

  @Get('export.csv')
  @RequireAnyPermission(...VIEW)
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'The filtered register as CSV (transactions-2026-11-12.csv)' })
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV file' })
  async exportCsv(@Query() q: RegisterExportQueryDto, @Res({ passthrough: true }) res: Response) {
    const { filename, csv } = await this.register.exportCsv(q);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return csv;
  }

  @Get(':txnNo')
  @RequireAnyPermission(...VIEW)
  @ApiOperation({ summary: 'One entry: ledger lines, the other lines on its receipt, countersign and reversal links' })
  @ApiOkResponse({ type: TransactionDetailDto })
  detail(@Param('txnNo') txnNo: string) {
    return this.register.detail(txnNo);
  }

  @Post(':txnNo/countersign')
  @HttpCode(200)
  @RequirePermissions('withdrawals.approve')
  @ApiOperation({ summary: "Countersign a held withdrawal with the approver's code (txn.countersign): the money moves, PAY voucher" })
  @ApiOkResponse({ type: ReceiptDto })
  countersign(@Param('txnNo') txnNo: string, @Body() body: CountersignDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.corrections.countersign(txnNo, body, auth, requestMeta(req, auth.sessionId));
  }

  @Post(':txnNo/decline')
  @HttpCode(200)
  @RequirePermissions('withdrawals.approve')
  @ApiOperation({ summary: 'Decline a held withdrawal (with a reason): nothing is paid, the hold is released' })
  @ApiOkResponse({ type: DeclinedDto })
  decline(@Param('txnNo') txnNo: string, @Body() body: DeclineDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.corrections.decline(txnNo, body.reason, auth, requestMeta(req, auth.sessionId));
  }

  @Post(':txnNo/reverse')
  @HttpCode(200)
  @RequirePermissions('superadmin')
  @ApiOperation({ summary: "Reverse an entry (and the rest of its receipt) with a reason and the super admin's code (txn.reverse): contra entries" })
  @ApiOkResponse({ type: ReversalDto })
  reverse(@Param('txnNo') txnNo: string, @Body() body: ReverseDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.corrections.reverse(txnNo, body, auth, requestMeta(req, auth.sessionId));
  }
}

/** Receipt reprint (PRD §4.4 print actions). */
@ApiTags('Transactions')
@ApiCookieAuth()
@RequireAnyPermission(...VIEW)
@Controller('receipts')
export class ReceiptsController {
  constructor(@Inject(TransactionsService) private readonly register: TransactionsService) {}

  @Get(':receiptNo')
  @ApiOperation({ summary: 'A receipt, voucher or reversal copy to reprint: every line, marked duplicate (the reprint is logged)' })
  @ApiOkResponse({ type: ReceiptCopyDto })
  receipt(@Param('receiptNo') receiptNo: string, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.register.receipt(receiptNo, auth, requestMeta(req, auth.sessionId));
  }
}
