import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { IS_PUBLIC, REQUIRED_PERMISSIONS } from '../../common/auth/decorators';
import { Errors } from '../../common/errors';
import { ENV, type Env } from '../../config/env';
import { AccessService } from '../access/access.service';
import { SessionService } from './session.service';
import { StaffDirectory } from './staff-directory';

type AuthedRequest = Request & { auth?: AuthContext };

/** Every route needs a live staff session unless marked @Public(). */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(ENV) private readonly env: Env,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(StaffDirectory) private readonly directory: StaffDirectory,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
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
    const { status: _status, ...staffFields } = s;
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
    if (!needed?.length) return true;
    const auth = ctx.switchToHttp().getRequest<AuthedRequest>().auth;
    if (!auth) throw Errors.unauthenticated();
    if (!needed.every((p) => auth.permissions.has(p))) throw Errors.forbidden();
    return true;
  }
}
