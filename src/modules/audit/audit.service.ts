import { Global, Inject, Injectable, Module } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { auditLog } from './audit.schema';

export type AuditEntry = {
  action: string;
  module: string;
  actor: { type: 'staff' | 'member' | 'system' | 'anonymous'; id?: string | null; name?: string | null; role?: string | null };
  record?: { type: string; id: string };
  otpVerified?: boolean;
  request?: { ip?: string | null; userAgent?: string | null; sessionId?: string | null };
  before?: unknown;
  after?: unknown;
  reason?: string | null;
};

/**
 * Writes to the append-only audit log. Pass the open transaction (`tx`) when auditing a change,
 * so the audit row commits or rolls back together with the change itself.
 */
@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async record(entry: AuditEntry, tx: DbOrTx = this.db): Promise<void> {
    await tx.insert(auditLog).values({
      action: entry.action,
      module: entry.module,
      actorType: entry.actor.type,
      actorId: entry.actor.id ?? null,
      actorName: entry.actor.name ?? null,
      actorRole: entry.actor.role ?? null,
      recordType: entry.record?.type ?? null,
      recordId: entry.record?.id ?? null,
      otpVerified: entry.otpVerified ?? false,
      ip: entry.request?.ip ?? null,
      userAgent: entry.request?.userAgent ?? null,
      sessionId: entry.request?.sessionId ?? null,
      before: entry.before ?? null,
      after: entry.after ?? null,
      reason: entry.reason ?? null,
    });
  }

  /** The latest entries about one record (a member's "Recent activity"). */
  async forRecord(recordType: string, recordId: string, limit = 20) {
    return this.db
      .select({ action: auditLog.action, at: auditLog.at, actorName: auditLog.actorName, after: auditLog.after, reason: auditLog.reason })
      .from(auditLog)
      .where(and(eq(auditLog.recordType, recordType), eq(auditLog.recordId, recordId)))
      .orderBy(desc(auditLog.at))
      .limit(limit);
  }
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
