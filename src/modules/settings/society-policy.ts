import { Global, Inject, Injectable, Module } from '@nestjs/common';
import { ENV, type Env } from '../../config/env';
import { DB, type Db } from '../../db/db.module';
import { DEFAULT_LIMIT_COUNTS, limitRules, societySettings } from './settings.schema';

/** Settings → Daily limit rules as seeded (used if the row is ever missing). */
const LIMIT_RULE_DEFAULTS = {
  enforce: true,
  resetAt: '23:59' as const,
  maxTopUpPaise: 300_000_00,
  counts: DEFAULT_LIMIT_COUNTS,
  topUpBy: 'superadmin' as const,
  bmTopUpCapPaise: 100_000_00,
  requireOtp: true,
  allowRequests: true,
  warnAtPercent: 90,
};

/**
 * Read-only view of the society's rules for other modules (sign-in idle timeout, withdrawal
 * threshold, collection target, top-up OTP). Global, and depends only on the database, so Auth can
 * use it without importing the Settings module. Reads the single settings row each time, so a
 * change on the Settings screen applies to the very next request.
 */
@Injectable()
export class SocietyPolicy {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private async row() {
    const [row] = await this.db
      .select({
        inactivityMinutes: societySettings.inactivityMinutes,
        withdrawalApprovalAbovePaise: societySettings.withdrawalApprovalAbovePaise,
        collectionTargetBp: societySettings.collectionTargetBp,
      })
      .from(societySettings)
      .limit(1);
    return row;
  }

  /** Sign out after inactivity. Falls back to SESSION_IDLE_MINUTES only if the settings row is missing. */
  async inactivityMinutes(): Promise<number> {
    return (await this.row())?.inactivityMinutes ?? this.env.SESSION_IDLE_MINUTES;
  }

  async withdrawalApprovalAbovePaise(): Promise<number> {
    return (await this.row())?.withdrawalApprovalAbovePaise ?? 50_000_00;
  }

  async collectionTargetBp(): Promise<number> {
    return (await this.row())?.collectionTargetBp ?? 9500;
  }

  /** Society settings → Member notifications: the switches the background jobs follow (module 12). */
  async memberNotifications(): Promise<{ guarantorAlert: boolean; guarantorAlertDaysOverdue: number; branchCashSummary: boolean; branchCashSummaryAt: string }> {
    const [r] = await this.db
      .select({
        guarantorAlert: societySettings.guarantorAlert,
        guarantorAlertDaysOverdue: societySettings.guarantorAlertDaysOverdue,
        branchCashSummary: societySettings.branchCashSummary,
        branchCashSummaryAt: societySettings.branchCashSummaryAt,
      })
      .from(societySettings)
      .limit(1);
    return r ?? { guarantorAlert: true, guarantorAlertDaysOverdue: 30, branchCashSummary: false, branchCashSummaryAt: '18:00' };
  }

  /**
   * The society's usual registration charges (Society settings → Fees & charges). The registration form doesn't
   * pre-fill them (staff type every amount); they are the defaults for members whose fees were never typed.
   */
  async registrationFees(): Promise<{ registrationFeePaise: number; monthlyDepositPaise: number; firstCompulsoryDepositPaise: number; passbookFeePaise: number }> {
    const [r] = await this.db
      .select({
        registrationFeePaise: societySettings.registrationFeePaise,
        monthlyDepositPaise: societySettings.monthlyDepositPaise,
        firstCompulsoryDepositPaise: societySettings.firstCompulsoryDepositPaise,
        passbookFeePaise: societySettings.passbookFeePaise,
      })
      .from(societySettings)
      .limit(1);
    return r ?? { registrationFeePaise: 0, monthlyDepositPaise: 1000_00, firstCompulsoryDepositPaise: 500_00, passbookFeePaise: 50_00 };
  }

  /** Settings → Fees & charges for loans: processing fee (1%, minimum ₹250) and the one-off late fee (0.25% of the EMI after 15 days). */
  async loanFees(): Promise<{ processingFeeBp: number; processingMinPaise: number; lateFeeBp: number; lateFeeGraceDays: number }> {
    const [r] = await this.db
      .select({
        processingFeeBp: societySettings.loanProcessingFeeBp,
        processingMinPaise: societySettings.loanProcessingMinPaise,
        lateFeeBp: societySettings.lateFeeBp,
        lateFeeGraceDays: societySettings.lateFeeGraceDays,
      })
      .from(societySettings)
      .limit(1);
    return r ?? { processingFeeBp: 100, processingMinPaise: 250_00, lateFeeBp: 25, lateFeeGraceDays: 15 };
  }

  /** Cash payouts above this are refused (Income Tax Act s. 269T); a Daily limit rule. */
  async cashPayoutCapPaise(): Promise<number> {
    const [r] = await this.db.select({ cap: limitRules.cashPayoutCapPaise }).from(limitRules).limit(1);
    return r?.cap ?? 20_000_00;
  }

  /** Settings → Daily limit rules, as the Daily limits module applies them (defaults if the row is missing). */
  async limitRules() {
    const [row] = await this.db.select().from(limitRules).limit(1);
    const r = row ?? LIMIT_RULE_DEFAULTS;
    return {
      enforce: r.enforce,
      resetAt: r.resetAt,
      maxTopUpPaise: r.maxTopUpPaise,
      counts: r.counts,
      topUpBy: r.topUpBy,
      bmTopUpCapPaise: r.bmTopUpCapPaise,
      requireOtp: r.requireOtp,
      allowRequests: r.allowRequests,
      warnAtPercent: r.warnAtPercent,
    };
  }

  async topUpRequiresOtp(): Promise<boolean> {
    const [r] = await this.db.select({ requireOtp: limitRules.requireOtp }).from(limitRules).limit(1);
    return r?.requireOtp ?? true;
  }
}

@Global()
@Module({ providers: [SocietyPolicy], exports: [SocietyPolicy] })
export class SettingsCoreModule {}
