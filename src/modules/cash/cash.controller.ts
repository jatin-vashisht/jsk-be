import { Body, Controller, Inject, Post, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth } from '../../common/auth/decorators';
import { requestMeta } from '../../common/request-meta';
import { ReceiptDto, RecordPaymentDto } from './cash.dto';
import { CounterService } from './counter.service';

/** Record payment at the counter (PRD §5.25). Permissions depend on the request: deposits.create / withdrawals.create, and cash.post for cash. */
@ApiTags('Transactions')
@ApiCookieAuth()
@Controller('transactions')
export class CashController {
  constructor(@Inject(CounterService) private readonly counter: CounterService) {}

  @Post()
  @ApiOperation({ summary: 'Post a deposit or withdrawal and get the receipt (savings, compulsory thrift, RD)' })
  @ApiCreatedResponse({ type: ReceiptDto })
  record(@Body() body: RecordPaymentDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.counter.record(body, auth, requestMeta(req, auth.sessionId));
  }
}
