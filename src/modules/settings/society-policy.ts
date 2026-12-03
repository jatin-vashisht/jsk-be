import { Global, Inject, Injectable, Module } from '@nestjs/common';
import { ENV, type Env } from '../../config/env';
import { DB, type Db } from '../../db/db.module';
import { limitRules, societySettings } from './settings.schema';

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

  /** Fees collected at registration (Society settings → Fees & charges). */
  async registrationFees(): Promise<{ admissionFeePaise: number; shareValuePaise: number; firstCompulsoryDepositPaise: number; passbookFeePaise: number }> {
    const [r] = await this.db
      .select({
        admissionFeePaise: societySettings.admissionFeePaise,
        shareValuePaise: societySettings.shareValuePaise,
        firstCompulsoryDepositPaise: societySettings.firstCompulsoryDepositPaise,
        passbookFeePaise: societySettings.passbookFeePaise,
      })
      .from(societySettings)
      .limit(1);
    return r ?? { admissionFeePaise: 100_00, shareValuePaise: 100_00, firstCompulsoryDepositPaise: 500_00, passbookFeePaise: 50_00 };
  }

  /** Cash payouts above this are refused (Income Tax Act s. 269T); a Daily limit rule. */
  async cashPayoutCapPaise(): Promise<number> {
    const [r] = await this.db.select({ cap: limitRules.cashPayoutCapPaise }).from(limitRules).limit(1);
    return r?.cap ?? 20_000_00;
  }

  async topUpRequiresOtp(): Promise<boolean> {
    const [r] = await this.db.select({ requireOtp: limitRules.requireOtp }).from(limitRules).limit(1);
    return r?.requireOtp ?? true;
  }
}

@Global()
@Module({ providers: [SocietyPolicy], exports: [SocietyPolicy] })
export class SettingsCoreModule {}
