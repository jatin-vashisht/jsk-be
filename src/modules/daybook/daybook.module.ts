import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module';
import { DayBookController } from './daybook.controller';
import { DayBookService } from './daybook.service';
import { DayLockModule } from './day-lock';

/**
 * Day book / day end (backend plan M12, decision D12). The lock that refuses postings to a closed
 * day (DayLock) is its own small module so the Cash module can use it without importing this one.
 */
@Module({ imports: [ApprovalsModule, DayLockModule], controllers: [DayBookController], providers: [DayBookService], exports: [DayBookService] })
export class DayBookModule {}
