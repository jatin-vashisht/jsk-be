import { type CanActivate, type ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { ALLOW_PASSWORD_CHANGE_PENDING, ANY_PERMISSION, IS_PUBLIC, REQUIRED_PERMISSIONS } from '../../common/auth/decorators';
import { Clock } from '../../common/clock';
import { AppError, Errors } from '../../common/errors';
import { ENV, type Env } from '../../config/env';
import { AccessService } from '../access/access.service';
import { withinLoginHours } from '../staff/staff-rules';
import { AuthService } from './auth.service';
import { SessionService } from './session.service';
import { StaffDirectory } from './staff-directory';

type AuthedRequest = Request & { auth?: AuthContext };

/**
 * Every route needs a live staff session unless marked @Public(). Also enforces, on every request:
 * the account is active, the allowed login hours, and a pending temporary-password change.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(ENV) private readonly env: Env,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(StaffDirectory) private readonly directory: StaffDirectory,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token: unknown = req.cookies?.[this.env.SESSION_COOKIE_NAME];
    if (typeof token !== 'string' || !token) throw Errors.unauthenticated();

    const session = await this.sessions.resolve(token);
    if (!session || session.subjectType !== 'staff') throw Errors.unauthenticated();
    const s = await this.directory.findById(session.subjectId);
    if (!s || s.status !== 'active') {
      await this.sessions.revoke(session.id, 'staff_not_active');
      throw Errors.unauthenticated();
    }
    if (!withinLoginHours(s.loginHours, this.clock.now(), this.clock.timeZone)) {
      await this.sessions.revoke(session.id, 'outside_login_hours');
      const e = AuthService.outsideHours(s.loginHours!);
      throw new AppError(HttpStatus.UNAUTHORIZED, 'OUTSIDE_LOGIN_HOURS', (e.getResponse() as { message: string }).message);
    }
    if (s.mustChangePassword && !this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE_PENDING, targets)) {
      throw new AppError(HttpStatus.FORBIDDEN, 'PASSWORD_CHANGE_REQUIRED', 'Change your temporary password to continue.');
    }
    const { status: _status, tempPasswordExpiresAt: _t, signInAlerts: _a, ...staffFields } = s;
    req.auth = { sessionId: session.id, staff: staffFields, permissions: await this.access.permissionsFor(s.id, s.roleCode) };
    return true;
  }
}

/** Enforces @RequirePermissions(...) after the session guard has identified the caller. */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const needed = this.reflector.getAllAndOverride<string[] | undefined>(REQUIRED_PERMISSIONS, [ctx.getHandler(), ctx.getClass()]);
    const anyOf = this.reflector.getAllAndOverride<string[] | undefined>(ANY_PERMISSION, [ctx.getHandler(), ctx.getClass()]);
    if (!needed?.length && !anyOf?.length) return true;
    const auth = ctx.switchToHttp().getRequest<AuthedRequest>().auth;
    if (!auth) throw Errors.unauthenticated();
    if (needed?.length && !needed.every((p) => auth.permissions.has(p))) throw Errors.forbidden();
    if (anyOf?.length && !anyOf.some((p) => auth.permissions.has(p))) throw Errors.forbidden();
    return true;
  }
}
