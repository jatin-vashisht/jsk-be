import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module';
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
  imports: [ApprovalsModule],
  controllers: [CashController, ReceiptsController],
  providers: [PostingService, CounterService, TransactionsService, CorrectionsService],
  exports: [PostingService],
})
export class CashModule {}
