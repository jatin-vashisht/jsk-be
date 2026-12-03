import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth } from '../../common/auth/decorators';
import { uuidOr404 } from '../../common/ids';
import { requestMeta } from '../../common/request-meta';
import {
  DeclineRequestDto,
  HistoryQueryDto,
  LimitHistoryDto,
  LimitRequestDto,
  LimitRequestedDto,
  LimitsTodayDto,
  MyLimitDto,
  RequestDeclinedDto,
  TopUpDoneDto,
  TopUpDto,
} from './limits.dto';
import { LimitsService } from './limits.service';

/**
 * Daily work limits (PRD §5.32, §6.6). Who may top up is checked per request: the super admin
 * (`limits.topup`), or branch managers for their own branch when Settings → Daily limit rules allow.
 */
@ApiTags('Daily limits')
@ApiCookieAuth()
@Controller('limits')
export class LimitsController {
  constructor(@Inject(LimitsService) private readonly limits: LimitsService) {}

  @Get('today')
  @ApiOperation({ summary: "Daily Top-up screen: totals, every cash staff member's limit (yesterday and today), pending requests, today's log" })
  @ApiOkResponse({ type: LimitsTodayDto })
  today(@CurrentAuth() auth: AuthContext) {
    return this.limits.today(auth);
  }

  @Get('me')
  @ApiOperation({ summary: 'Your own limit today: allotted, used (by kind), left, largest single entry, your request' })
  @ApiOkResponse({ type: MyLimitDto })
  mine(@CurrentAuth() auth: AuthContext) {
    return this.limits.mine(auth);
  }

  @Post('topups')
  @ApiOperation({ summary: 'Top up one or more staff (adds to today\'s limit); approval code for the batch unless switched off; can approve a request' })
  @ApiCreatedResponse({ type: TopUpDoneDto })
  topUp(@Body() body: TopUpDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.limits.topUp(body, auth, requestMeta(req, auth.sessionId));
  }

  @Post('requests')
  @ApiOperation({ summary: 'Ask the super admin for more limit today (one waiting request at a time)' })
  @ApiCreatedResponse({ type: LimitRequestedDto })
  request(@Body() body: LimitRequestDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.limits.request(body, auth, requestMeta(req, auth.sessionId));
  }

  @Post('requests/:id/decline')
  @HttpCode(200)
  @ApiOperation({ summary: 'Decline an extra-limit request (approving = POST /limits/topups with its requestId)' })
  @ApiOkResponse({ type: RequestDeclinedDto })
  decline(@Param('id') id: string, @Body() body: DeclineRequestDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.limits.decline(uuidOr404(id), body.note, auth, requestMeta(req, auth.sessionId));
  }

  @Get('staff/:staffNo/history')
  @ApiOperation({ summary: "Limit history (allotted, used per day): your own, or anyone's for whoever tops up" })
  @ApiOkResponse({ type: LimitHistoryDto })
  history(@Param('staffNo') staffNo: string, @Query() q: HistoryQueryDto, @CurrentAuth() auth: AuthContext) {
    return this.limits.history(staffNo, q.days, auth);
  }
}
