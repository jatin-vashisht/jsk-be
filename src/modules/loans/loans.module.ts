import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { AccountsModule } from '../accounts/accounts.module';
import { ApprovalsModule } from '../approvals/approvals.module';
import { CashModule } from '../cash/cash.module';
import { GuarantorsController, RecoveryController, RepaymentsController } from './loan-lists.controller';
import { LoanChangesController } from './loan-changes.controller';
import { LoanChangesService } from './loan-changes.service';
import { LoanListsService } from './loan-lists.service';
import { LoanServicingService } from './loan-servicing.service';
import { LoansReadService } from './loans-read.service';
import { LoansController } from './loans.controller';
import { LoansService } from './loans.service';

/** Loans (module 10): application, guarantors and liens, approval, issue, EMIs to closure, part-payment and top-up, repayments, guarantors, recovery. */
@Module({
  imports: [CashModule, AccountsModule, ApprovalsModule, FilesModule],
  controllers: [LoansController, LoanChangesController, RepaymentsController, GuarantorsController, RecoveryController],
  providers: [LoansService, LoansReadService, LoanServicingService, LoanListsService, LoanChangesService],
  exports: [LoansService, LoanListsService, LoanServicingService, LoansReadService],
})
export class LoansModule {}
