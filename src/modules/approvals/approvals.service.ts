import { DB, type Db } from '../../db/db.module';
import { staff } from '../staff/staff.schema';
import { eq } from 'drizzle-orm';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { AuthContext } from '../../common/auth/auth-context';
import { AppError, Errors } from '../../common/errors';
import { OtpService } from '../auth/otp.service';

/** Actions that need the approver's own one-time code (backend plan §4.3). Each owning module registers its own. */
export const APPROVAL_ACTIONS = ['txn.countersign', 'txn.reverse', 'limits.topup', 'loan.approve', 'loan.top_up', 'daybook.approve', 'daybook.reopen', 'member.deactivate'] as const;
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];

/** What the approver is approving, worked out by the module that owns the record. */
export type ApprovalSubject = { recordId: string; amountPaise: number; text: string };

/**
 * Registered by the owning module: who may approve (a permission key, or a check when it depends on
 * society rules), and what exactly (checks the record's state too).
 */
export type Approvable = {
  permission: string | ((auth: AuthContext) => Promise<boolean>);
  describe(recordId: string, auth: AuthContext): Promise<ApprovalSubject>;
};

type ApprovalContext = { action?: string; recordId?: string; amountPaise?: number };

/**
 * Step-up approvals: a code sent to the approver's own email, bound to the action, the record and
 * the amount. The action endpoint then calls `confirm`, which checks the code and that it was issued
 * to this person for exactly this approval. Single-use, expires, limited attempts (OtpService).
 */
@Injectable()
export class ApprovalsService {
  private readonly handlers = new Map<ApprovalAction, Approvable>();

  constructor(
    @Inject(OtpService) private readonly otp: OtpService,
    @Inject(DB) private readonly db: Db,
  ) {}

  register(action: ApprovalAction, handler: Approvable) {
    this.handlers.set(action, handler);
  }

  /** Checks the caller may approve, describes the record and sends the code. */
  async challenge(action: ApprovalAction, recordId: string, auth: AuthContext, ip?: string | null) {
    const handler = this.handlers.get(action);
    if (!handler) throw Errors.notFound('Approval action');
    const allowed = typeof handler.permission === 'string' ? auth.permissions.has(handler.permission) : await handler.permission(auth);
    if (!allowed) throw Errors.forbidden();
    const subject = await handler.describe(recordId, auth);
    const view = await this.otp.issue({
      subject: { type: 'staff', id: auth.staff.id, name: auth.staff.fullName },
      purpose: 'approval',
      destination: auth.staff.email,
      mobile: (await this.db.select({ mobile: staff.mobile }).from(staff).where(eq(staff.id, auth.staff.id)).limit(1))[0]?.mobile ?? null,
      context: { action, recordId: subject.recordId, amountPaise: subject.amountPaise },
      actionText: subject.text,
      ip,
    });
    return { ...view, action, recordId: subject.recordId, amountPaise: subject.amountPaise, actionText: subject.text };
  }

  /** A fresh code for the same approval (after the resend wait). Only the person it was sent to. */
  async resend(challengeId: string, auth: AuthContext) {
    const c = await this.otp.peek(challengeId, 'approval');
    if (c.subjectId !== auth.staff.id) throw this.mismatch();
    return this.otp.resend(challengeId);
  }

  /** Verifies the code and that it was issued to `auth` for exactly this action, record and amount. */
  async confirm(challengeId: string, code: string, expected: { action: ApprovalAction; recordId: string; amountPaise: number }, auth: AuthContext) {
    const c = await this.otp.peek(challengeId, 'approval');
    const ctx = c.context as ApprovalContext; // always set when an approval code is issued
    if (c.subjectId !== auth.staff.id || ctx.action !== expected.action || ctx.recordId !== expected.recordId || ctx.amountPaise !== expected.amountPaise) throw this.mismatch();
    await this.otp.verify(challengeId, code, 'approval');
  }

  private mismatch() {
    return new AppError(HttpStatus.FORBIDDEN, 'APPROVAL_MISMATCH', 'This code was issued for a different approval. Ask for a new one.');
  }
}
