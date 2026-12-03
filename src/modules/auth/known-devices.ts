import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { and, count, eq } from 'drizzle-orm';
import { Clock } from '../../common/clock';
import { DB, type Db } from '../../db/db.module';
import { knownDevices, type SubjectType } from './auth.schema';

/** Browsers each person has signed in from (only a hash of the device cookie is stored). */
@Injectable()
export class KnownDevices {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
  ) {}

  /**
   * Records a sign-in from this browser. `isNew`: the person never used it before;
   * `hadOthers`: they had signed in from some other browser before (so the very first sign-in isn't "new").
   */
  async seen(subject: { type: SubjectType; id: string }, deviceId: string, label: string): Promise<{ isNew: boolean; hadOthers: boolean }> {
    const deviceHash = createHash('sha256').update(deviceId).digest('hex');
    const now = this.clock.now();
    const mine = and(eq(knownDevices.subjectType, subject.type), eq(knownDevices.subjectId, subject.id));
    const updated = await this.db
      .update(knownDevices)
      .set({ lastSeenAt: now, label })
      .where(and(mine, eq(knownDevices.deviceHash, deviceHash)))
      .returning({ id: knownDevices.id });
    if (updated.length) return { isNew: false, hadOthers: true };
    const [{ n }] = await this.db.select({ n: count() }).from(knownDevices).where(mine);
    const inserted = await this.db
      .insert(knownDevices)
      .values({ subjectType: subject.type, subjectId: subject.id, deviceHash, label, firstSeenAt: now, lastSeenAt: now })
      .onConflictDoNothing()
      .returning({ id: knownDevices.id });
    return { isNew: inserted.length > 0, hadOthers: n > 0 };
  }
}
