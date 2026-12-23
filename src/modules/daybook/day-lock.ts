import { HttpStatus, Injectable, Module } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { formatDate, type IsoDate } from '../../common/dates';
import { AppError } from '../../common/errors';
import type { DbOrTx } from '../../db/db.module';

export const dayClosed = (date: IsoDate) =>
  new AppError(HttpStatus.CONFLICT, 'DAY_CLOSED', `The day book for ${formatDate(date)} is approved, so the day is closed. Ask the super admin to reopen it to post more entries.`);

/**
 * The day-end lock (decision D12): once a date's day book is approved, nothing more can be posted
 * to it. The PostingService calls `assertOpen` first in every posting transaction. It takes a
 * share lock on that date's day book row, so an approval (which takes an update lock) waits for
 * postings already running, and postings that start after the approval see the closed day.
 */
@Injectable()
export class DayLock {
  async assertOpen(tx: DbOrTx, date: IsoDate): Promise<void> {
    const { rows } = await tx.execute<{ status: string }>(sql`select status from day_books where business_date = ${date} for share`);
    if (rows[0]?.status === 'approved') throw dayClosed(date);
  }
}

@Module({ providers: [DayLock], exports: [DayLock] })
export class DayLockModule {}
