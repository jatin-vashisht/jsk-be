/**
 * What can be uploaded where (PRD §8 documents table; backend plan §7, decision DEC-11). Pure rules:
 * purposes, allowed types and sizes, the file's real type from its first bytes ("magic bytes"), and
 * the storage key. Unit-tested.
 */
export type FileKind = 'pdf' | 'jpg' | 'png' | 'csv';
export type OwnerType = 'member' | 'loan' | 'staff' | 'report_run';

type PurposeRule = {
  label: string;
  owner: OwnerType;
  kinds: FileKind[];
  maxBytes: number;
  /** false = one current file (a new upload replaces it); true = several (income proofs). */
  multiple: boolean;
  /** Required by the PRD screen (the API still accepts the record without it; the screen asks). */
  required: boolean;
  /** Identity documents: every view is written to the audit log. */
  kyc: boolean;
};

const MB = 1024 * 1024;
const DOCS: FileKind[] = ['pdf', 'jpg', 'png'];
const IMAGES: FileKind[] = ['jpg', 'png'];

export const PURPOSES = {
  member_photo: { label: 'Passport-size photograph', owner: 'member', kinds: IMAGES, maxBytes: 2 * MB, multiple: false, required: true, kyc: false },
  member_signature: { label: 'Signature', owner: 'member', kinds: IMAGES, maxBytes: 2 * MB, multiple: false, required: true, kyc: false },
  // Scanned registration documents (upstream frontend Dec 2026): PDF, JPG or PNG up to 5 MB.
  member_aadhaar: { label: 'Aadhaar card', owner: 'member', kinds: DOCS, maxBytes: 5 * MB, multiple: false, required: true, kyc: true },
  member_pan: { label: 'PAN card or signed Form 60', owner: 'member', kinds: DOCS, maxBytes: 5 * MB, multiple: false, required: false, kyc: true },
  member_bank_proof: { label: 'Bank passbook or cancelled cheque', owner: 'member', kinds: DOCS, maxBytes: 5 * MB, multiple: false, required: false, kyc: true },
  member_application: { label: 'Signed application form', owner: 'member', kinds: DOCS, maxBytes: 5 * MB, multiple: false, required: true, kyc: false },
  member_address_proof: { label: 'Proof of current address', owner: 'member', kinds: DOCS, maxBytes: 5 * MB, multiple: false, required: false, kyc: true },
  member_introducer: { label: "Introducer's declaration", owner: 'member', kinds: DOCS, maxBytes: 5 * MB, multiple: false, required: false, kyc: false },
  member_closure_request: { label: 'Signed closure request', owner: 'member', kinds: DOCS, maxBytes: 5 * MB, multiple: false, required: false, kyc: false },
  loan_application: { label: 'Signed application form', owner: 'loan', kinds: DOCS, maxBytes: 5 * MB, multiple: false, required: true, kyc: false },
  loan_income_proof: { label: 'Income proof (salary slip, ITR or bank statement)', owner: 'loan', kinds: DOCS, maxBytes: 5 * MB, multiple: true, required: true, kyc: false },
  loan_guarantor_consent: { label: 'Guarantor consent forms', owner: 'loan', kinds: DOCS, maxBytes: 5 * MB, multiple: true, required: true, kyc: false },
  loan_agreement: { label: 'Loan agreement (signed)', owner: 'loan', kinds: DOCS, maxBytes: 5 * MB, multiple: false, required: true, kyc: false },
  staff_photo: { label: 'Staff photo', owner: 'staff', kinds: IMAGES, maxBytes: 2 * MB, multiple: false, required: false, kyc: false },
  staff_aadhaar: { label: 'Aadhaar copy', owner: 'staff', kinds: DOCS, maxBytes: 2 * MB, multiple: false, required: false, kyc: true },
  staff_pan: { label: 'PAN copy', owner: 'staff', kinds: DOCS, maxBytes: 2 * MB, multiple: false, required: false, kyc: true },
  profile_photo: { label: 'Profile photo', owner: 'staff', kinds: IMAGES, maxBytes: 2 * MB, multiple: false, required: false, kyc: false },
  report_export: { label: 'Report file', owner: 'report_run', kinds: ['csv'], maxBytes: 50 * MB, multiple: false, required: false, kyc: false },
} as const satisfies Record<string, PurposeRule>;
export type Purpose = keyof typeof PURPOSES;
export const UPLOAD_PURPOSES = (Object.keys(PURPOSES) as Purpose[]).filter((p) => p !== 'report_export');

export const KIND_MIME: Record<FileKind, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png', csv: 'text/csv' };
const KIND_LABEL: Record<FileKind, string> = { pdf: 'PDF', jpg: 'JPG', png: 'PNG', csv: 'CSV' };

/** The real type from the first bytes (what the browser says the type is can't be trusted). */
export function sniff(head: Uint8Array): FileKind | null {
  const b = (i: number) => head[i];
  if (head.length >= 5 && b(0) === 0x25 && b(1) === 0x50 && b(2) === 0x44 && b(3) === 0x46 && b(4) === 0x2d) return 'pdf'; // %PDF-
  if (head.length >= 3 && b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'jpg';
  if (head.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b(i) === v)) return 'png';
  return null;
}

/** "PDF, JPG or PNG · max 2 MB" */
export function acceptsText(purpose: Purpose): string {
  const r = PURPOSES[purpose];
  const kinds = r.kinds.map((k) => KIND_LABEL[k]);
  const list = kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} or ${kinds[kinds.length - 1]}` : kinds[0];
  return `${list} · max ${Math.round(r.maxBytes / MB)} MB`;
}

/** Why an upload is refused, or null when it's fine. */
export function uploadProblem(purpose: Purpose, sizeBytes: number, head: Uint8Array): string | null {
  const r = PURPOSES[purpose];
  if (sizeBytes === 0) return 'The file is empty.';
  if (sizeBytes > r.maxBytes) return `The file is larger than ${Math.round(r.maxBytes / MB)} MB.`;
  const kind = sniff(head);
  if (!kind || !(r.kinds as readonly FileKind[]).includes(kind)) return `${r.label} must be ${acceptsText(purpose).split(' · ')[0]}.`;
  return null;
}

/**
 * Where the bytes live in the bucket: by area and month, named by the file id only — never a
 * member's name or Aadhaar number (backend plan §7).
 */
export function storageKey(purpose: Purpose, fileId: string, kind: FileKind, createdOn: string): string {
  const area = purpose === 'report_export' ? 'exports' : PURPOSES[purpose].kyc || purpose.startsWith('member_') ? 'kyc' : purpose.startsWith('loan_') ? 'loans' : 'staff';
  const [y, m] = createdOn.split('-');
  return `${area}/${y}/${m}/${fileId}.${kind}`;
}

/** The owner a number points at: 101249 member (account number), LN-… loan, STF-… staff. */
export function ownerTypeOf(no: string): OwnerType | null {
  if (/^10\d{4,}$/.test(no)) return 'member';
  if (/^LN-\d{4}-\d+$/i.test(no)) return 'loan';
  if (/^STF-\d+$/i.test(no)) return 'staff';
  return null;
}

/** A safe download name: letters, digits, dot, dash, underscore and spaces only. */
export function safeName(name: string, kind: FileKind): string {
  const leaf = name.split(/[\\/]/).pop() ?? '';
  const base = leaf.replace(/\.[^.]*$/, '').replace(/[^\w .-]+/g, '_').replace(/^\.+/, '').trim().slice(0, 80) || 'file';
  return `${base}.${kind === 'jpg' ? 'jpg' : kind}`;
}
