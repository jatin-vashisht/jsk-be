import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { AppError } from '../../common/errors';
import { rupees } from '../../common/money';
import type { DbOrTx } from '../../db/db.module';
import { Notify } from '../notifications/notify';
import { SocietyPolicy } from '../settings/society-policy';
import { staff } from '../staff/staff.schema';
import { counted, limitKind } from './limits-rules';
import { staffDailyLimits } from './limits.schema';

export type Usage = { staffId: string; type: string; mode: string; amountPaise: number; businessDate: string };

/**
 * The PostingService's side of daily limits: inside the posting's own database transaction it
 * checks the staff member's limit for a counted cash entry and adds it to "used" (the row is locked,
 * so two entries at once can't go over). The super admin has no limit.
 */
@Injectable()
export class LimitUsage {
  constructor(
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
    @Inject(Notify) private readonly notify: Notify,
  ) {}

  private async countedFor(tx: DbOrTx, u: Usage) {
    const [who] = await tx.select({ role: staff.roleCode, counts: staff.limitCounts, maxSingle: staff.maxSinglePaise, name: staff.fullName }).from(staff).where(eq(staff.id, u.staffId));
    if (who.role === 'SUPER_ADMIN') return null;
    const rules = await this.policy.limitRules();
    return counted(limitKind(u.type, u.mode), rules.counts, who.counts) ? { rules, maxSingle: who.maxSingle, name: who.name } : null;
  }

  async consume(tx: DbOrTx, u: Usage) {
    const c = await this.countedFor(tx, u);
    if (!c) return;
    const [row] = await tx
      .select()
      .from(staffDailyLimits)
      .where(and(eq(staffDailyLimits.staffId, u.staffId), eq(staffDailyLimits.businessDate, u.businessDate)))
      .for('update');
    if (c.rules.enforce) {
      if (!row || row.limitPaise <= 0) throw new AppError(HttpStatus.CONFLICT, 'LIMIT_NOT_TOPPED_UP', "Your daily limit hasn't been topped up yet today. Ask the super admin for a top-up.");
      if (c.maxSingle > 0 && u.amountPaise > c.maxSingle) {
        throw new AppError(HttpStatus.CONFLICT, 'LIMIT_SINGLE_ENTRY', `${rupees(u.amountPaise)} is more than your largest single cash entry (${rupees(c.maxSingle)}).`, { maxSinglePaise: c.maxSingle });
      }
      const left = row.limitPaise - row.usedPaise;
      if (u.amountPaise > left) {
        throw new AppError(HttpStatus.CONFLICT, 'LIMIT_EXCEEDED', `Over your daily limit: this ${rupees(u.amountPaise)} cash entry needs more than the ${rupees(Math.max(0, left))} you have left today.`, {
          limitPaise: row.limitPaise,
          usedPaise: row.usedPaise,
          leftPaise: Math.max(0, left),
        });
      }
    }
    // Not enforced (or within the limit): the usage is always recorded.
    const [after] = await tx
      .insert(staffDailyLimits)
      .values({ staffId: u.staffId, businessDate: u.businessDate, usedPaise: u.amountPaise })
      .onConflictDoUpdate({ target: [staffDailyLimits.staffId, staffDailyLimits.businessDate], set: { usedPaise: sql`${staffDailyLimits.usedPaise} + ${u.amountPaise}` } })
      .returning();
    // N8: tell whoever tops up when this entry crosses the warning level, and again when it's all used.
    if (after.limitPaise > 0) {
      const pct = (paise: number) => Math.floor((paise * 100) / after.limitPaise);
      const before = pct(after.usedPaise - u.amountPaise);
      const now = pct(after.usedPaise);
      const crossed = [c.rules.warnAtPercent, 100].filter((level) => before < level && now >= level);
      if (crossed.length) {
        const level = Math.max(...crossed);
        await this.notify.emit(
          tx,
          { type: 'limit.warning', staffId: u.staffId, staffName: c.name, usedPaise: after.usedPaise, limitPaise: after.limitPaise, percent: level === 100 ? 100 : now },
          `limit-warning:${u.staffId}:${u.businessDate}:${level}:${after.limitPaise}`,
        );
      }
    }
  }

  /** A reversal of a counted entry gives that day's limit back. */
  async release(tx: DbOrTx, u: Usage) {
    if (!(await this.countedFor(tx, u))) return;
    await tx
      .update(staffDailyLimits)
      .set({ usedPaise: sql`greatest(${staffDailyLimits.usedPaise} - ${u.amountPaise}, 0)` })
      .where(and(eq(staffDailyLimits.staffId, u.staffId), eq(staffDailyLimits.businessDate, u.businessDate)));
  }
}
