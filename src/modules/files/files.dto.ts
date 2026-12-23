import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { PURPOSES, UPLOAD_PURPOSES } from './files-rules';

/** Files (PRD §8). Uploads are multipart/form-data: the file in `file`, the fields below. */
export class UploadDto extends createZodDto(
  z.object({
    purpose: z.enum(UPLOAD_PURPOSES as [string, ...string[]], { error: 'Which document is this?' }).describe(UPLOAD_PURPOSES.join(' · ')),
    owner: z
      .string()
      .trim()
      .toUpperCase()
      .optional()
      .describe('JSV-M-1249 · LN-2026-0149 · STF-004 · "me" (profile photo). Leave out on a form that is not saved yet: the file waits and is attached when the form is saved'),
  }),
) {}

export class OwnerQueryDto extends createZodDto(z.object({ owner: z.string({ error: 'Whose documents?' }).trim().min(1, 'Whose documents?').describe('JSV-M-1249 · LN-2026-0149 · STF-004 · me') })) {}
export class FileIdDto extends createZodDto(z.object({ id: z.uuid({ error: 'Unknown file' }) })) {}
export class ContentQueryDto extends createZodDto(z.object({ download: z.enum(['1', 'true', '0', 'false']).optional().describe('1 = save as a file instead of opening it') })) {}

const purpose = z.enum(Object.keys(PURPOSES) as [string, ...string[]]);
export const fileViewSchema = z.object({
  id: z.uuid(),
  purpose,
  label: z.string(),
  name: z.string(),
  mime: z.string(),
  sizeBytes: z.number().int(),
  status: z.enum(['pending', 'active', 'replaced', 'deleted']).describe('pending = waiting for its form to be saved'),
  uploadedAt: z.string(),
  uploadedBy: z.string().nullable(),
  url: z.string().describe('GET it to view (add ?download=1 to save)'),
});
export class FileViewDto extends createZodDto(fileViewSchema) {}

export class DocumentsDto extends createZodDto(
  z.object({
    owner: z.object({ type: z.enum(['member', 'loan', 'staff']), no: z.string() }),
    slots: z.array(
      z.object({
        purpose,
        label: z.string(),
        accepts: z.string().describe('PDF, JPG or PNG · max 2 MB'),
        maxBytes: z.number().int(),
        required: z.boolean(),
        multiple: z.boolean().describe('true: several files (income proofs); false: a new upload replaces the current one'),
        canUpload: z.boolean(),
        files: z.array(fileViewSchema),
      }),
    ),
  }),
) {}

export class DeletedDto extends createZodDto(z.object({ deleted: z.literal(true) })) {}

