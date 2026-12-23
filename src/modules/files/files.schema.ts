import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, oneOf, tstz } from '../../db/columns';
import { staff } from '../staff/staff.schema';

/**
 * Uploaded and generated files (backend plan §7, decision DEC-11). The bytes are in FileStorage (S3 in
 * production) under `storage_key`; this row says what the file is, whose it is and who put it there.
 * pending  = uploaded on a form whose record doesn't exist yet (Register member, New loan, Add staff);
 *            linked when the form is saved, deleted by the hourly clean-up after 24 h if never saved
 * active   = the current file for its owner and purpose
 * replaced = an older file a new upload replaced (kept: history of KYC documents)
 * deleted  = removed by staff (kept for the audit trail unless it was an unsaved pending upload)
 */
export const FILE_STATUSES = ['pending', 'active', 'replaced', 'deleted'] as const;
export type FileStatus = (typeof FILE_STATUSES)[number];

export const files = pgTable(
  'files',
  {
    id: id(),
    purpose: text().notNull(), // files-rules.ts PURPOSES
    ownerType: text().$type<'member' | 'loan' | 'staff' | 'report_run'>(),
    ownerId: uuid(),
    storageKey: text().notNull().unique(),
    originalName: text().notNull(),
    mime: text().notNull(),
    kind: text().$type<'pdf' | 'jpg' | 'png' | 'csv'>().notNull(),
    sizeBytes: integer().notNull(),
    sha256: text().notNull(),
    status: text().$type<FileStatus>().notNull(),
    uploadedByStaffId: uuid().references(() => staff.id),
    createdAt: createdAt(),
    linkedAt: tstz(),
    deletedAt: tstz(),
    deletedByStaffId: uuid().references(() => staff.id),
  },
  (t) => [
    check('files_status_chk', oneOf(t.status, FILE_STATUSES)),
    check('files_kind_chk', oneOf(t.kind, ['pdf', 'jpg', 'png', 'csv'])),
    check('files_owner_type_chk', oneOf(t.ownerType, ['member', 'loan', 'staff', 'report_run'])), // null while pending
    check('files_size_chk', sql`${t.sizeBytes} > 0`),
    index('files_owner_idx').on(t.ownerType, t.ownerId, t.purpose),
    index('files_status_idx').on(t.status, t.createdAt),
  ],
);
