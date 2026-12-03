import { Module } from '@nestjs/common';
import { CashController } from './cash.controller';
import { CounterService } from './counter.service';
import { PostingService } from './posting.service';

/** Money: the PostingService (used by Accounts, Members and later Loans) and the counter endpoint. */
@Module({ controllers: [CashController], providers: [PostingService, CounterService], exports: [PostingService] })
export class CashModule {}
