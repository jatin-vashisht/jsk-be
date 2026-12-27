import { Inject, Injectable } from '@nestjs/common';
import { eq, or } from 'drizzle-orm';
import { DB, type Db } from '../../db/db.module';
import { roles } from '../access/access.schema';
import type { RoleCode } from '../access/permissions';
import { branches } from '../settings/settings.schema';
import type { LoginHoursPreset } from '../staff/staff-rules';
import { staff, staffCredentials } from '../staff/staff.schema';

/**
 * The few staff facts sign-in needs. Lives in Auth until the Staff module exists; then it becomes
 * that module's exported service (Auth must not own staff data).
 */
@Injectable()
export class StaffDirectory {
  constructor(@Inject(DB) private readonly db: Db) {}

  private readonly columns = {
    id: staff.id,
    staffNo: staff.staffNo,
    username: staff.username,
    fullName: staff.fullName,
    email: staff.email,
    mobile: staff.mobile,
    status: staff.status,
    roleCode: staff.roleCode,
    roleName: roles.name,
    branchId: staff.branchId,
    branchName: branches.name,
    counterLabel: staff.counterLabel,
    startPage: staff.startPage,
    signInAlerts: staff.signInAlerts,
    loginHours: staff.loginHours,
    mustChangePassword: staffCredentials.mustChange,
    tempPasswordExpiresAt: staffCredentials.tempPasswordExpiresAt,
  };

  private base() {
    return this.db.select(this.columns).from(staff).innerJoin(roles, eq(roles.code, staff.roleCode)).innerJoin(branches, eq(branches.id, staff.branchId)).leftJoin(staffCredentials, eq(staffCredentials.staffId, staff.id));
  }

  /** By username (any case) or staff ID (any case). */
  async findByLogin(login: string) {
    const v = login.trim();
    const [row] = await this.base()
      .where(or(eq(staff.username, v.toLowerCase()), eq(staff.staffNo, v.toUpperCase())))
      .limit(1);
    return row ? { ...row, roleCode: row.roleCode as RoleCode, loginHours: row.loginHours as LoginHoursPreset | null, mustChangePassword: row.mustChangePassword ?? false } : null;
  }

  async findById(id: string) {
    const [row] = await this.base().where(eq(staff.id, id)).limit(1);
    return row ? { ...row, roleCode: row.roleCode as RoleCode, loginHours: row.loginHours as LoginHoursPreset | null, mustChangePassword: row.mustChangePassword ?? false } : null;
  }

  async credentials(staffId: string) {
    const [row] = await this.db.select().from(staffCredentials).where(eq(staffCredentials.staffId, staffId)).limit(1);
    return row ?? null;
  }

  async recordPasswordFailure(staffId: string, failedCount: number, lockedUntil: Date | null) {
    await this.db.update(staffCredentials).set({ failedCount, lockedUntil }).where(eq(staffCredentials.staffId, staffId));
  }

  async setPassword(staffId: string, passwordHash: string, at: Date) {
    await this.db.update(staffCredentials).set({ passwordHash, mustChange: false, tempPasswordExpiresAt: null, failedCount: 0, lockedUntil: null, changedAt: at }).where(eq(staffCredentials.staffId, staffId));
  }

  async clearPasswordFailures(staffId: string) {
    await this.db.update(staffCredentials).set({ failedCount: 0, lockedUntil: null }).where(eq(staffCredentials.staffId, staffId));
  }
}

export type StaffRecord = NonNullable<Awaited<ReturnType<StaffDirectory['findById']>>>;
