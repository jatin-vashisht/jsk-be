import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AuthContext } from './auth-context';

export const IS_PUBLIC = 'auth:isPublic';
export const REQUIRED_PERMISSIONS = 'auth:requiredPermissions';
export const ANY_PERMISSION = 'auth:anyPermission';
export const ALLOW_PASSWORD_CHANGE_PENDING = 'auth:allowPasswordChangePending';

/** No sign-in needed (health check, login endpoints). Everything else requires a session. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Reachable while a temporary password still has to be changed (me, logout, change password). */
export const AllowWhilePasswordChangePending = () => SetMetadata(ALLOW_PASSWORD_CHANGE_PENDING, true);

/** The signed-in staff member must hold every listed permission key. */
export const RequirePermissions = (...keys: string[]) => SetMetadata(REQUIRED_PERMISSIONS, keys);

/** The signed-in staff member must hold at least one of the listed permission keys. */
export const RequireAnyPermission = (...keys: string[]) => SetMetadata(ANY_PERMISSION, keys);

/** The signed-in staff member's context (set by the session guard). */
export const CurrentAuth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  return ctx.switchToHttp().getRequest().auth;
});
