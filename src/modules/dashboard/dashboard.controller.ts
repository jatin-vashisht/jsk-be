import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequirePermissions } from '../../common/auth/decorators';
import {
  DashboardEmisDueDto,
  DashboardFlowsDto,
  DashboardMyCounterDto,
  DashboardPortfolioDto,
  DashboardRecentTransactionsDto,
  DashboardReportsGlanceDto,
  DashboardSummaryDto,
  EmisDueQueryDto,
  FlowsQueryDto,
  RecentTransactionsQueryDto,
} from './dashboard.dto';
import { DashboardService } from './dashboard.service';

@ApiTags('Dashboard')
@ApiCookieAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly dashboard: DashboardService) {}

  @Get('summary')
  @RequirePermissions('dashboard.society')
  @ApiOperation({ summary: 'KPI cards: members, loan outstanding, deposits, today’s collection (each with % change)' })
  @ApiOkResponse({ type: DashboardSummaryDto })
  summary() {
    return this.dashboard.summary();
  }

  @Get('reports-glance')
  @RequirePermissions('dashboard.society')
  @ApiOperation({ summary: 'Reports at a glance: today’s day book (closing cash, entries), overdue & NPA, interest this financial year, FDs maturing in 30 days' })
  @ApiOkResponse({ type: DashboardReportsGlanceDto })
  reportsGlance() {
    return this.dashboard.reportsGlance();
  }

  @Get('flows')
  @RequirePermissions('dashboard.society')
  @ApiOperation({ summary: 'Collections vs disbursements per month (6M / 1Y), totals and EMI collection efficiency' })
  @ApiOkResponse({ type: DashboardFlowsDto })
  flows(@Query() q: FlowsQueryDto) {
    return this.dashboard.flows(q.range);
  }

  @Get('portfolio')
  @RequirePermissions('dashboard.society')
  @ApiOperation({ summary: 'Loan portfolio health buckets and money at risk' })
  @ApiOkResponse({ type: DashboardPortfolioDto })
  portfolio() {
    return this.dashboard.portfolio();
  }

  @Get('recent-transactions')
  @RequirePermissions('dashboard.society')
  @ApiOperation({ summary: 'Today’s latest transactions with screen labels; filter All / Deposits / EMIs / Disbursals' })
  @ApiOkResponse({ type: DashboardRecentTransactionsDto })
  recent(@Query() q: RecentTransactionsQueryDto) {
    return this.dashboard.recentTransactions(q.type, q.limit);
  }

  @Get('emis-due')
  @RequirePermissions('dashboard.society')
  @ApiOperation({ summary: 'EMIs due today plus unpaid ones from the last 7 days' })
  @ApiOkResponse({ type: DashboardEmisDueDto })
  async emisDue(@Query() q: EmisDueQueryDto) {
    const { all: _all, ...rest } = await this.dashboard.emisDue(q.limit);
    return rest;
  }

  @Get('my-counter')
  @RequirePermissions('cash.post')
  @ApiOperation({ summary: 'Cashier dashboard: what I collected and paid out today, my branch’s EMIs due, KYC waiting' })
  @ApiOkResponse({ type: DashboardMyCounterDto })
  myCounter(@CurrentAuth() auth: AuthContext) {
    return this.dashboard.myCounter(auth);
  }
}
