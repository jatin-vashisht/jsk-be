import type { RoleCode } from '../../modules/access/permissions';
import type { LoginHoursPreset } from '../../modules/staff/staff-rules';

/** Who is calling, attached to the request by the session guard. */
export type AuthContext = {
  sessionId: string;
  staff: {
    id: string;
    staffNo: string;
    username: string;
    fullName: string;
    email: string;
    roleCode: RoleCode;
    roleName: string;
    branchId: string;
    branchName: string;
    counterLabel: string | null;
    startPage: string;
    loginHours: LoginHoursPreset | null;
    mustChangePassword: boolean;
  };
  permissions: Set<string>;
};
