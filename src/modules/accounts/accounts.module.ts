import { Module } from '@nestjs/common';
import { CashModule } from '../cash/cash.module';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { DepositsController } from './deposits.controller';
import { DepositsService } from './deposits.service';

/** Deposit accounts. Money moves only through the Cash module's PostingService. */
@Module({ imports: [CashModule], controllers: [AccountsController, DepositsController], providers: [AccountsService, DepositsService], exports: [AccountsService, DepositsService] })
export class AccountsModule {}
