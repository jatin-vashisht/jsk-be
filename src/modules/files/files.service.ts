import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Clock } from '../../common/clock';
import { AppError, Errors, FieldErrors } from '../../common/errors';
import { uuidv7 } from '../../common/ids';
import type { RequestMeta } from '../../common/request-meta';
import { DB, type Db, type DbOrTx } from '../../db/db.module';
import { FILE_STORAGE, type FileStorage } from '../../infra/storage/storage';
import { AuditService } from '../audit/audit.service';
import { acceptsText, KIND_MIME, ownerTypeOf, PURPOSES, safeName, sniff, storageKey, uploadProblem, type FileKind, type OwnerType, type Purpose } from './files-rules';
import { files } from './files.schema';

type FileRow = typeof files.$inferSelect;
export type Owner = { type: OwnerType; id: string; no: string };
export type FileView = { id: string; purpose: Purpose; label: string; name: string; mime: string; sizeBytes: number; status: string; uploadedAt: string; uploadedBy: string | null; url: string };

/** Pending uploads older than this are deleted by the clean-up job (the form was never saved). */
export const PENDING_HOURS = 24;

/** Read-only lookups of the owner by its number (the owning modules link files through `link`). */
const OWNER_SQL: Record<'member' | 'loan' | 'staff', (no: string) => ReturnType<typeof sql>> = {
  member: (no) => sql`select id, member_no as no from members where member_no = ${no}`,
  loan: (no) => sql`select id, loan_no as no from loans where loan_no = ${no}`,
  staff: (no) => sql`select id, staff_no as no from staff where staff_no = ${no}`,
};

/**
 * Files (backend plan M14, DEC-11): uploads go **through the API** (checked before anything is
 * stored), bytes into FileStorage (S3 / S3Mock / a local folder), a row here per file. Members,
 * loans and staff link pending uploads to their record when their form is saved (`link`).
 */
@Injectable()
export class FilesService {
  private readonly logger = new Logger('Files');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
  ) {}

  // ── Who may do what ─────────────────────────────────────────────────────────────────────────
  private mayUpload(purpose: Purpose, owner: Owner | null, auth: AuthContext): boolean {
    const p = auth.permissions;
    if (purpose === 'profile_photo') return !owner || owner.id === auth.staff.id;
    switch (PURPOSES[purpose].owner) {
      case 'member':
        return owner ? p.has('members.edit') || p.has('members.create') : p.has('members.create');
      case 'loan':
        return p.has('loans.create') || p.has('loans.edit');
      case 'staff':
        return p.has('superadmin');
      default:
        return false;
    }
  }

  private mayView(f: Pick<FileRow, 'purpose' | 'ownerType' | 'ownerId' | 'uploadedByStaffId' | 'status'>, auth: AuthContext): boolean {
    const p = auth.permissions;
    if (f.status === 'pending') return f.uploadedByStaffId === auth.staff.id;
    if (f.purpose === 'profile_photo') return true; // shown next to the person's name across the app
    switch (f.ownerType) {
      case 'member':
        return p.has('members.view');
      case 'loan':
        return p.has('loans.view');
      case 'staff':
        return p.has('superadmin') || f.ownerId === auth.staff.id;
      case 'report_run':
        return p.has('reports.view');
      default:
        return false;
    }
  }

  private actor(auth: AuthContext) {
    return { type: 'staff' as const, id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleCode };
  }

  async owner(no: string, auth?: AuthContext): Promise<Owner> {
    if (no.toLowerCase() === 'me' && auth) return { type: 'staff', id: auth.staff.id, no: auth.staff.staffNo };
    const type = ownerTypeOf(no);
    if (!type || type === 'report_run') throw new FieldErrors({ owner: 'Use a member ID, loan number or staff ID' });
    const { rows } = await this.db.execute<{ id: string; no: string }>(OWNER_SQL[type](no.toUpperCase()));
    if (!rows[0]) throw Errors.notFound(type === 'member' ? 'Member' : type === 'loan' ? 'Loan' : 'Staff member');
    return { type, id: rows[0].id, no: rows[0].no };
  }

  private view(f: FileRow, uploader?: string | null): FileView {
    return {
      id: f.id,
      purpose: f.purpose as Purpose,
      label: PURPOSES[f.purpose as Purpose].label,
      name: f.originalName,
      mime: f.mime,
      sizeBytes: f.sizeBytes,
      status: f.status,
      uploadedAt: f.createdAt.toISOString(),
      uploadedBy: uploader ?? null,
      url: `/api/v1/files/${f.id}/content`,
    };
  }

  // ── Upload ──────────────────────────────────────────────────────────────────────────────────
  /** Checks, stores and records one upload. With an owner it becomes that record's current file; without one it waits (pending) for its form to be saved. */
  async upload(input: { buffer: Buffer; originalName: string; size: number }, purpose: Purpose, ownerNo: string | undefined, auth: AuthContext, meta: RequestMeta) {
    const rule = PURPOSES[purpose];
    const owner = ownerNo ? await this.owner(ownerNo, auth) : purpose === 'profile_photo' ? await this.owner('me', auth) : null;
    if (owner && owner.type !== rule.owner) throw new FieldErrors({ owner: `${rule.label} belongs to a ${rule.owner}` });
    if (!this.mayUpload(purpose, owner, auth)) throw Errors.forbidden();
    const problem = uploadProblem(purpose, input.size, input.buffer.subarray(0, 16));
    if (problem) throw new FieldErrors({ file: problem });

    const id = uuidv7();
    const kind = sniff(input.buffer.subarray(0, 16)) as FileKind;
    const now = this.clock.now();
    const key = storageKey(purpose, id, kind, this.clock.today());
    await this.storage.put(key, input.buffer, KIND_MIME[kind]);
    try {
      const row = await this.db.transaction(async (tx) => {
        if (owner && !rule.multiple) await this.replaceCurrent(tx, owner, purpose);
        const [r] = await tx
          .insert(files)
          .values({
            id,
            purpose,
            ownerType: owner?.type ?? null,
            ownerId: owner?.id ?? null,
            storageKey: key,
            originalName: safeName(input.originalName, kind),
            mime: KIND_MIME[kind],
            kind,
            sizeBytes: input.size,
            sha256: createHash('sha256').update(input.buffer).digest('hex'),
            status: owner ? 'active' : 'pending',
            uploadedByStaffId: auth.staff.id,
            createdAt: now,
            linkedAt: owner ? now : null,
          })
          .returning();
        await this.audit.record(
          { action: 'file.uploaded', module: 'files', actor: this.actor(auth), record: owner ? { type: owner.type, id: owner.no } : { type: 'file', id }, after: { fileId: id, purpose, name: r.originalName, sizeBytes: input.size }, request: meta },
          tx,
        );
        return r;
      });
      return this.view(row, auth.staff.fullName);
    } catch (e) {
      await this.storage.delete(key).catch(() => undefined);
      throw e;
    }
  }

  private async replaceCurrent(tx: DbOrTx, owner: Owner, purpose: string) {
    await tx
      .update(files)
      .set({ status: 'replaced' })
      .where(and(eq(files.ownerType, owner.type), eq(files.ownerId, owner.id), eq(files.purpose, purpose), eq(files.status, 'active')));
  }

  /**
   * Links pending uploads to the record their form just created or saved (called by the owning
   * module inside its own transaction). Only the person who uploaded them, only the right purposes.
   * `fileIds` maps each purpose to one id or a list (multiple purposes).
   */
  async link(tx: DbOrTx, fileIds: Partial<Record<Purpose, string | string[] | undefined>>, owner: Owner, auth: AuthContext, field = 'documents') {
    const wanted = Object.entries(fileIds).flatMap(([purpose, v]) => (v == null ? [] : (Array.isArray(v) ? v : [v]).map((id) => ({ purpose: purpose as Purpose, id }))));
    if (!wanted.length) return [];
    const rows = await tx.select().from(files).where(inArray(files.id, wanted.map((w) => w.id))).for('update');
    const errors: Record<string, string> = {};
    for (const w of wanted) {
      const f = rows.find((r) => r.id === w.id);
      const at = `${field}.${w.purpose}`;
      if (!f || f.uploadedByStaffId !== auth.staff.id) errors[at] = 'Upload the file again';
      else if (f.purpose !== w.purpose) errors[at] = `That file was uploaded as ${PURPOSES[f.purpose as Purpose].label}`;
      else if (f.status !== 'pending' && !(f.status === 'active' && f.ownerId === owner.id)) errors[at] = 'That file is already attached elsewhere';
      else if (PURPOSES[w.purpose].owner !== owner.type) errors[at] = `${PURPOSES[w.purpose].label} can't be attached here`;
    }
    if (Object.keys(errors).length) throw new FieldErrors(errors);
    const now = this.clock.now();
    for (const purpose of new Set(wanted.map((w) => w.purpose))) {
      const ids = wanted.filter((w) => w.purpose === purpose).map((w) => w.id);
      if (!PURPOSES[purpose].multiple) {
        await tx
          .update(files)
          .set({ status: 'replaced' })
          .where(and(eq(files.ownerType, owner.type), eq(files.ownerId, owner.id), eq(files.purpose, purpose), eq(files.status, 'active'), sql`${files.id} not in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`));
      }
      await tx.update(files).set({ status: 'active', ownerType: owner.type, ownerId: owner.id, linkedAt: now }).where(inArray(files.id, ids));
    }
    return wanted.map((w) => w.id);
  }

  /** Generated files (report exports, module 14): stored and recorded in one go, owned by their run. */
  async saveGenerated(tx: DbOrTx, input: { buffer: Buffer; name: string; ownerId: string; staffId: string | null }) {
    const id = uuidv7();
    const key = storageKey('report_export', id, 'csv', this.clock.today());
    await this.storage.put(key, input.buffer, 'text/csv; charset=utf-8');
    const [r] = await tx
      .insert(files)
      .values({
        id,
        purpose: 'report_export',
        ownerType: 'report_run',
        ownerId: input.ownerId,
        storageKey: key,
        originalName: input.name,
        mime: 'text/csv',
        kind: 'csv',
        sizeBytes: Math.max(1, input.buffer.length),
        sha256: createHash('sha256').update(input.buffer).digest('hex'),
        status: 'active',
        uploadedByStaffId: input.staffId,
        createdAt: this.clock.now(),
        linkedAt: this.clock.now(),
      })
      .returning();
    return r;
  }

  // ── Read ────────────────────────────────────────────────────────────────────────────────────
  /** A record's documents: each purpose it can have, with its current file(s). */
  async list(ownerNo: string, auth: AuthContext) {
    const owner = await this.owner(ownerNo, auth);
    const rows = await this.db
      .select({ f: files, by: sql<string | null>`(select full_name from staff s where s.id = ${files.uploadedByStaffId})` })
      .from(files)
      .where(and(eq(files.ownerType, owner.type), eq(files.ownerId, owner.id), eq(files.status, 'active')))
      .orderBy(desc(files.createdAt));
    const visible = rows.filter((r) => this.mayView(r.f, auth));
    if (rows.length && !visible.length) throw Errors.forbidden();
    if (!rows.length && !this.mayView({ purpose: '', ownerType: owner.type, ownerId: owner.id, uploadedByStaffId: null, status: 'active' }, auth)) throw Errors.forbidden();
    const purposes = (Object.keys(PURPOSES) as Purpose[]).filter((p) => PURPOSES[p].owner === owner.type);
    return {
      owner: { type: owner.type, no: owner.no },
      slots: purposes.map((purpose) => ({
        purpose,
        label: PURPOSES[purpose].label,
        accepts: acceptsText(purpose),
        maxBytes: PURPOSES[purpose].maxBytes,
        required: PURPOSES[purpose].required,
        multiple: PURPOSES[purpose].multiple,
        canUpload: this.mayUpload(purpose, owner, auth),
        files: visible.filter((r) => r.f.purpose === purpose).map((r) => this.view(r.f, r.by)),
      })),
    };
  }

  private async row(id: string): Promise<FileRow> {
    const [f] = await this.db.select().from(files).where(eq(files.id, id));
    if (!f || f.status === 'deleted') throw Errors.notFound('File');
    return f;
  }

  async info(id: string, auth: AuthContext) {
    const f = await this.row(id);
    if (!this.mayView(f, auth)) throw Errors.forbidden();
    return this.view(f);
  }

  /** The bytes, for the browser. Every view of an identity document is written to the audit log. */
  async content(id: string, auth: AuthContext, meta: RequestMeta, download: boolean) {
    const f = await this.row(id);
    if (!this.mayView(f, auth)) throw Errors.forbidden();
    let body: Buffer;
    try {
      body = await this.storage.get(f.storageKey);
    } catch (e) {
      this.logger.error(`File ${f.id} (${f.storageKey}) can't be read: ${(e as Error).message}`);
      throw new AppError(HttpStatus.BAD_GATEWAY, 'FILE_UNAVAILABLE', "The file can't be read from storage right now. Try again in a minute.");
    }
    const kyc = PURPOSES[f.purpose as Purpose].kyc;
    if (kyc || f.purpose === 'report_export') {
      await this.audit.record({
        action: f.purpose === 'report_export' ? 'report.downloaded' : 'file.viewed',
        module: f.purpose === 'report_export' ? 'reports' : 'files',
        actor: this.actor(auth),
        record: { type: 'file', id: f.id },
        after: { purpose: f.purpose, name: f.originalName, download },
        request: meta,
      });
    }
    return { body, mime: f.mime, name: f.originalName, download: download || f.kind === 'csv' };
  }

  /** The current profile / member photo, as a URL for the screens (null when there is none). */
  async photoUrl(ownerType: OwnerType, ownerId: string, purpose: Purpose): Promise<string | null> {
    const [f] = await this.db
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.ownerType, ownerType), eq(files.ownerId, ownerId), eq(files.purpose, purpose), eq(files.status, 'active')))
      .orderBy(desc(files.createdAt))
      .limit(1);
    return f ? `/api/v1/files/${f.id}/content` : null;
  }

  async remove(id: string, auth: AuthContext, meta: RequestMeta) {
    const f = await this.row(id);
    const owner = f.ownerType && f.ownerId ? ({ type: f.ownerType, id: f.ownerId, no: '' } as Owner) : null;
    if (f.purpose === 'report_export' || !this.mayUpload(f.purpose as Purpose, owner, auth) || (f.status === 'pending' && f.uploadedByStaffId !== auth.staff.id)) throw Errors.forbidden();
    await this.db.transaction(async (tx) => {
      await tx.update(files).set({ status: 'deleted', deletedAt: this.clock.now(), deletedByStaffId: auth.staff.id }).where(eq(files.id, id));
      await this.audit.record({ action: 'file.deleted', module: 'files', actor: this.actor(auth), record: { type: 'file', id }, after: { purpose: f.purpose, name: f.originalName }, request: meta }, tx);
    });
    // An upload that was never attached to anything has no history worth keeping.
    if (f.status === 'pending') await this.storage.delete(f.storageKey).catch(() => undefined);
    return { deleted: true as const };
  }

  /** Hourly job: pending uploads whose form was never saved (older than 24 h) are deleted, bytes included. */
  async cleanup(): Promise<{ deleted: number }> {
    const before = new Date(this.clock.now().getTime() - PENDING_HOURS * 3600_000);
    const old = await this.db.select().from(files).where(and(eq(files.status, 'pending'), lt(files.createdAt, before))).limit(500);
    for (const f of old) {
      await this.storage.delete(f.storageKey).catch((e: Error) => this.logger.warn(`Clean-up of ${f.storageKey} failed: ${e.message}`));
      await this.db.update(files).set({ status: 'deleted', deletedAt: this.clock.now() }).where(eq(files.id, f.id));
    }
    return { deleted: old.length };
  }

  async storageOk(): Promise<boolean> {
    return this.storage.check().catch(() => false);
  }
}
