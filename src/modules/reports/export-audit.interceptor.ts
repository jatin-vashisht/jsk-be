import { Inject, Injectable, Logger, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { from, mergeMap, type Observable } from 'rxjs';
import type { AuthContext } from '../../common/auth/auth-context';
import { requestMeta } from '../../common/request-meta';
import { AuditService } from '../audit/audit.service';

/**
 * "Every export is recorded in the Audit Log" (PRD §5.26, §11): any CSV a screen downloads
 * (members, loans, transactions, staff, repayments, day book, deposits, audit log…) writes one audit
 * row with who, which file and the filters used — without each controller having to remember.
 * Report downloads from the library are audited by the Reports and Files modules themselves.
 */
@Injectable()
export class ExportAuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger('ExportAudit');

  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<Request & { auth?: AuthContext }>();
    const res = ctx.switchToHttp().getResponse<Response>();
    return next.handle().pipe(
      mergeMap((body) =>
        from(
          (async () => {
            const cd = res.getHeader('Content-Disposition');
            if (req.method === 'GET' && req.auth && typeof cd === 'string' && cd.startsWith('attachment') && req.path.endsWith('.csv')) {
              const file = /filename="([^"]+)"/.exec(cd)?.[1] ?? req.path;
              await this.audit
                .record({
                  action: 'export.downloaded',
                  module: 'reports',
                  actor: { type: 'staff', id: req.auth.staff.id, name: req.auth.staff.fullName, role: req.auth.staff.roleCode },
                  record: { type: 'export', id: file },
                  after: { path: req.path.replace(/^\/api\/v1/, ''), filters: req.query },
                  request: requestMeta(req, req.auth.sessionId),
                })
                .catch((e: Error) => this.logger.warn(`Export audit failed for ${req.path}: ${e.message}`));
            }
            return body;
          })(),
        ),
      ),
    );
  }
}
