import { boolean, index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { id, tstz } from '../../db/columns';

/**
 * Append-only audit log (backend plan M16). A database trigger (migration 0001) rejects UPDATE
 * and DELETE, so history can't be rewritten even by a bug in the app.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: id(),
    at: tstz().notNull().defaultNow(),
    actorType: text().$type<'staff' | 'member' | 'system' | 'anonymous'>().notNull(),
    actorId: uuid(),
    actorName: text(),
    actorRole: text(),
    action: text().notNull(), // e.g. auth.login.succeeded
    module: text().notNull(),
    recordType: text(),
    recordId: text(),
    otpVerified: boolean().notNull().default(false),
    ip: text(),
    userAgent: text(),
    sessionId: uuid(),
    before: jsonb(),
    after: jsonb(),
    reason: text(),
  },
  (t) => [index('audit_at_idx').on(t.at), index('audit_record_idx').on(t.recordType, t.recordId), index('audit_actor_idx').on(t.actorId)],
);
