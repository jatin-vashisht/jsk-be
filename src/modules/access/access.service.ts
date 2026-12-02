import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DB, type Db } from '../../db/db.module';
import { staffPermissionOverrides } from '../staff/staff.schema';
import { rolePermissions } from './access.schema';
import { effectivePermissions, type RoleCode } from './permissions';

/** Effective permissions = the role's defaults in the DB ± this person's overrides. */
@Injectable()
export class AccessService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async permissionsFor(staffId: string, roleCode: RoleCode): Promise<Set<string>> {
    const [defaults, overrides] = await Promise.all([
      this.db.select({ key: rolePermissions.permissionKey }).from(rolePermissions).where(eq(rolePermissions.roleCode, roleCode)),
      this.db
        .select({ permissionKey: staffPermissionOverrides.permissionKey, effect: staffPermissionOverrides.effect })
        .from(staffPermissionOverrides)
        .where(eq(staffPermissionOverrides.staffId, staffId)),
    ]);
    return effectivePermissions(
      roleCode,
      overrides,
      defaults.map((d) => d.key),
    );
  }
}
