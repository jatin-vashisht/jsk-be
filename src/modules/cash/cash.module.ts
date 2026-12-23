import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module';
import { DayLockModule } from '../daybook/day-lock';
import { LimitsModule } from '../limits/limits.module';
import { CashController, ReceiptsController } from './cash.controller';
import { CorrectionsService } from './corrections.service';
import { CounterService } from './counter.service';
import { PostingService } from './posting.service';
import { TransactionsService } from './transactions.service';

/**
 * Money: the PostingService (used by Accounts, Members and later Loans), the counter, the register,
 * receipt reprints, countersign and reversals (approval codes from ApprovalsModule).
 */
@Module({
  imports: [ApprovalsModule, LimitsModule, DayLockModule],
  controllers: [CashController, ReceiptsController],
  providers: [PostingService, CounterService, TransactionsService, CorrectionsService],
  exports: [PostingService],
})
export class CashModule {}
