import { Body, Controller, Get, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequirePermissions } from '../../common/auth/decorators';
import { requestMeta } from '../../common/request-meta';
import { receiptSchema } from '../cash/cash.dto';
import { accountDetailSchema, AccountDetailDto, OpenAccountDto } from './accounts.dto';
import { AccountsService } from './accounts.service';
import { DepositsService } from './deposits.service';

class PassbookQueryDto extends createZodDto(
  z.object({
    period: z.enum(['fy', '3m', '30d', 'all']).default('fy').describe('This FY, last 3 months, last 30 days, all time'),
    type: z.enum(['all', 'credit', 'debit']).default('all'),
  }),
) {}

const row = z.object({
  txnNo: z.string(),
  receiptNo: z.string().nullable(),
  postedAt: z.string(),
  businessDate: z.string(),
  particulars: z.string(),
  mode: z.string(),
  reference: z.string().nullable(),
  debitPaise: z.number().int(),
  creditPaise: z.number().int(),
  balancePaise: z.number().int().describe('Running balance after this entry'),
  postedBy: z.string().nullable(),
});
class PassbookDto extends createZodDto(
  z.object({
    account: z.object({ accountNo: z.string(), product: z.string(), productName: z.string(), member: z.object({ memberNo: z.string(), fullName: z.string() }) }),
    from: z.string().nullable(),
    to: z.string(),
    openingBalancePaise: z.number().int(),
    credits: z.object({ totalPaise: z.number().int(), count: z.number().int() }),
    debits: z.object({ totalPaise: z.number().int(), count: z.number().int() }),
    closingBalancePaise: z.number().int(),
    rows: z.array(row),
  }),
) {}

class OpenedAccountDto extends createZodDto(z.object({ account: accountDetailSchema, receipt: receiptSchema.nullable().describe('null when no money was paid in') })) {}

/** Deposit accounts (PRD §5.23, §5.8). Opening needs deposits.create (+ cash.post for cash); reading needs deposits.view. */
@ApiTags('Accounts')
@ApiCookieAuth()
@Controller('accounts')
export class AccountsController {
  constructor(
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(DepositsService) private readonly deposits: DepositsService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Open a savings account, RD (first instalment paid) or FD (principal paid)' })
  @ApiCreatedResponse({ type: OpenedAccountDto })
  open(@Body() body: OpenAccountDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.accounts.open(body, auth, requestMeta(req, auth.sessionId));
  }

  @Get(':accountNo/passbook')
  @RequirePermissions('deposits.view')
  @ApiOperation({ summary: 'Passbook: entries with a running balance, opening/closing balance and totals' })
  @ApiOkResponse({ type: PassbookDto })
  passbook(@Param('accountNo') accountNo: string, @Query() q: PassbookQueryDto) {
    return this.deposits.passbook(accountNo, q.period, q.type);
  }

  @Get(':accountNo/passbook.csv')
  @RequirePermissions('deposits.view')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'The passbook as a CSV file (passbook-SB-1001-2026-11-12.csv)' })
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV file' })
  async passbookCsv(@Param('accountNo') accountNo: string, @Query() q: PassbookQueryDto, @Res({ passthrough: true }) res: Response) {
    const { filename, csv } = await this.deposits.passbookCsv(accountNo, q.period, q.type);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return csv;
  }

  @Get(':accountNo')
  @RequirePermissions('deposits.view')
  @ApiOperation({ summary: 'Account details: balance, blocked, available, member, RD/FD terms' })
  @ApiOkResponse({ type: AccountDetailDto })
  detail(@Param('accountNo') accountNo: string) {
    return this.accounts.detail(accountNo);
  }
}
