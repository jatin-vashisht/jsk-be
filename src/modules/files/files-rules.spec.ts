import { acceptsText, ownerTypeOf, PURPOSES, safeName, sniff, storageKey, UPLOAD_PURPOSES, uploadProblem } from './files-rules';

const PDF = new TextEncoder().encode('%PDF-1.7\n');
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const EXE = new TextEncoder().encode('MZ\x90\x00');

describe('file rules (PRD §8)', () => {
  it('recognises PDF, JPG and PNG by their first bytes, nothing else', () => {
    expect(sniff(PDF)).toBe('pdf');
    expect(sniff(JPG)).toBe('jpg');
    expect(sniff(PNG)).toBe('png');
    expect(sniff(EXE)).toBeNull();
    expect(sniff(new Uint8Array([0x89, 0x50]))).toBeNull();
    expect(sniff(new Uint8Array([]))).toBeNull();
  });

  it('checks size and real type for each purpose', () => {
    expect(uploadProblem('member_aadhaar', 1000, PDF)).toBeNull();
    expect(uploadProblem('member_photo', 1000, PDF)).toBe('Passport-size photograph must be JPG or PNG.');
    expect(uploadProblem('member_photo', 1000, PNG)).toBeNull();
    expect(uploadProblem('member_pan', 0, PDF)).toBe('The file is empty.');
    expect(uploadProblem('member_pan', 2 * 1024 * 1024 + 1, PDF)).toBe('The file is larger than 2 MB.');
    expect(uploadProblem('loan_income_proof', 4 * 1024 * 1024, JPG)).toBeNull();
    expect(uploadProblem('loan_agreement', 1000, EXE)).toBe('Loan agreement (signed) must be PDF, JPG or PNG.');
    expect(acceptsText('member_aadhaar')).toBe('PDF, JPG or PNG · max 2 MB');
    expect(acceptsText('loan_application')).toBe('PDF, JPG or PNG · max 5 MB');
    expect(acceptsText('report_export')).toBe('CSV · max 50 MB');
    expect(UPLOAD_PURPOSES).not.toContain('report_export');
    expect(PURPOSES.loan_income_proof.multiple).toBe(true);
  });

  it('keeps names and ID numbers out of the storage key', () => {
    expect(storageKey('member_aadhaar', '0193a', 'pdf', '2026-11-12')).toBe('kyc/2026/11/0193a.pdf');
    expect(storageKey('member_photo', '0193b', 'jpg', '2026-11-12')).toBe('kyc/2026/11/0193b.jpg');
    expect(storageKey('loan_agreement', '0193c', 'pdf', '2026-12-01')).toBe('loans/2026/12/0193c.pdf');
    expect(storageKey('staff_aadhaar', '0193d', 'png', '2027-01-03')).toBe('kyc/2027/01/0193d.png');
    expect(storageKey('profile_photo', '0193e', 'png', '2027-01-03')).toBe('staff/2027/01/0193e.png');
    expect(storageKey('report_export', '0193f', 'csv', '2027-01-03')).toBe('exports/2027/01/0193f.csv');
  });

  it('works out the owner from its number and cleans download names', () => {
    expect(ownerTypeOf('JSV-M-1249')).toBe('member');
    expect(ownerTypeOf('ln-2026-0149')).toBe('loan');
    expect(ownerTypeOf('STF-004')).toBe('staff');
    expect(ownerTypeOf('TXN-200001')).toBeNull();
    expect(safeName('Aadhaar card (front).PDF', 'pdf')).toBe('Aadhaar card _front_.pdf');
    expect(safeName('../../etc/passwd', 'png')).toBe('passwd.png');
    expect(safeName('', 'jpg')).toBe('file.jpg');
  });
});
