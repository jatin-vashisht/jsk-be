import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { RequirePermissions } from '../../common/auth/decorators';
import { DepositsService } from './deposits.service';

class DepositListQueryDto extends createZodDto(
  z.object({
    tab: z.enum(['all', 'SB', 'RD', 'FD', 'blocked']).default('all').describe('Compulsory deposits and shares are "member capital", not listed here'),
    status: z.enum(['active', 'closure_requested', 'all']).default('active'),
    branchId: z.uuid().optional(),
    q: z.string().trim().max(60).optional().describe('Account no., member name or ID, mobile'),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().pipe(z.union([z.literal(10), z.literal(25), z.literal(50)])).default(10),
  }),
) {}

const money = z.number().int();
class DepositsOverviewDto extends createZodDto(
  z.object({
    totals: z.object({
      depositsPaise: money.describe('Savings + RD + FD balances'),
      accounts: z.number().int(),
      changePct: z.number().nullable().describe('Change since the start of the month'),
      blockedPaise: money,
      blockedAccounts: z.number().int(),
      maturing: z.object({ paise: money, count: z.number().int() }).describe('FDs maturing in the next 30 days'),
      interestPaidFyPaise: money,
    }),
    schemes: z.array(z.object({ product: z.string(), name: z.string(), rateBp: z.number().int(), accounts: z.number().int(), balancePaise: money, blockedPaise: money, sharePct: z.number() })),
    memberCapital: z.object({ shareCapital: z.object({ paise: money, members: z.number().int() }), compulsory: z.object({ paise: money, members: z.number().int() }) }),
  }),
) {}

class DepositListDto extends createZodDto(
  z.object({
    items: z.array(
      z.object({
        accountNo: z.string(),
        product: z.string(),
        productName: z.string(),
        status: z.string(),
        openedOn: z.string(),
        rateBp: z.number().int(),
        balancePaise: money,
        blockedPaise: money,
        availablePaise: money,
        detail: z.string(),
        member: z.object({ memberNo: z.string(), fullName: z.string(), mobile: z.string() }),
        branch: z.object({ id: z.uuid(), name: z.string() }),
      }),
    ),
    page: z.number().int(),
    pageSize: z.number().int(),
    total: z.number().int(),
  }),
) {}

/** Deposits screen (PRD §5.23). */
@ApiTags('Deposits')
@ApiCookieAuth()
@RequirePermissions('deposits.view')
@Controller('deposits')
export class DepositsController {
  constructor(@Inject(DepositsService) private readonly deposits: DepositsService) {}

  @Get('overview')
  @ApiOperation({ summary: 'KPIs, deposit schemes table and member capital' })
  @ApiOkResponse({ type: DepositsOverviewDto })
  overview() {
    return this.deposits.overview();
  }

  @Get('accounts')
  @ApiOperation({ summary: 'Savings, RD and FD accounts with tabs, filters and search' })
  @ApiOkResponse({ type: DepositListDto })
  list(@Query() q: DepositListQueryDto) {
    return this.deposits.list(q);
  }
}
