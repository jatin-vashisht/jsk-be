import { and, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { FILE_STORAGE, S3Storage, type FileStorage } from '../src/infra/storage/storage';
import { auditLog } from '../src/modules/audit/audit.schema';
import { files } from '../src/modules/files/files.schema';
import { FilesService } from '../src/modules/files/files.service';
import { members } from '../src/modules/members/members.schema';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { limitsNotEnforced } from './helpers/limits';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const EXE = Buffer.from('MZ\x90\x00 this is not a document');
const big = (bytes: number) => Buffer.concat([PDF, Buffer.alloc(bytes - PDF.length, 0x20)]);

/**
 * Files (PRD §8, decision DEC-11): uploads through the API checked by size and real type, stored in
 * FileStorage (local folder in tests; S3Mock for the S3 driver), attached to members / loans / staff,
 * viewed through the API with permission checks and audited KYC views.
 */
describe('Files and documents', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: TestStaff;
  let cashier: TestStaff;
  const cookies: Record<string, string> = {};
  let storage: FileStorage;

  const upload = (who: string, purpose: string, content: Buffer | null, opts: { owner?: string; name?: string } = {}) => {
    const r = t.request().post('/api/v1/files').set('Cookie', cookies[who]).field('purpose', purpose);
    if (opts.owner) r.field('owner', opts.owner);
    return content ? r.attach('file', content, opts.name ?? 'document.pdf') : r;
  };
  const get = (who: string, path: string) => t.request().get(`/api/v1${path}`).set('Cookie', cookies[who]);
  const send = (who: string, method: 'post' | 'delete' | 'patch', path: string, body?: object) => t.request()[method](`/api/v1${path}`).set('Cookie', cookies[who]).send(body ?? {});
  const row = async (id: string) => (await t.db.select().from(files).where(eq(files.id, id)))[0];
  const member = {
    fullName: 'Test Kumar Singh', guardianName: 'Ram Kumar Singh', dateOfBirth: '1988-05-20', gender: 'male', occupation: 'Shopkeeper', mobile: '9811045672',
    email: 'test.singh@example.com', aadhaar: '4521 8890 7731', pan: 'abcps1234k', addressLine: 'H.No. 12, Gali 4', locality: 'Badli', city: 'Delhi', state: 'Delhi', pinCode: '110042',
    membershipType: 'ordinary', shares: 2, nomineeName: 'Sunita Singh', nomineeRelation: 'spouse', bankAccount: '30451234567', ifsc: 'sbin0001234', bankName: 'State Bank of India', declaration: true,
  };

  beforeAll(async () => {
    t = await createTestApp();
    storage = t.app.get(FILE_STORAGE);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T12:00:00+05:30');
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    cashier = await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    await createStaff(t.db, ref, { role: 'RECOVERY_AGENT', username: 'sandeep.r' });
    await createStaff(t.db, ref, { role: 'DATA_ENTRY', username: 'pooja.r' });
    await createStaff(t.db, ref, { role: 'LOAN_OFFICER', username: 'sunita.b' });
    for (const u of ['krishna.v', 'meena.k', 'sandeep.r', 'pooja.r', 'sunita.b']) cookies[u] = await signIn(t, u);
    const f = factories(t.db, ref);
    const ramesh = await f.member({ name: 'Ramesh Kumar Gupta', no: 'JSV-M-0412' });
    await f.account(ramesh.id, { product: 'SB', balance: 1_00_000, no: 'SB-0412' });
  });

  it("uploads a member's photo, shows it in the documents list, serves the bytes, and replaces it with a new one", async () => {
    const r = await upload('meena.k', 'member_photo', PNG, { owner: 'JSV-M-0412', name: 'ramesh photo.png' }).expect(201);
    expect(r.body).toMatchObject({ purpose: 'member_photo', label: 'Passport-size photograph', name: 'ramesh photo.png', mime: 'image/png', sizeBytes: PNG.length, status: 'active', uploadedBy: cashier.fullName, url: `/api/v1/files/${r.body.id}/content` });
    const stored = await row(r.body.id);
    expect(stored.storageKey).toBe(`kyc/2026/11/${r.body.id}.png`);
    expect(stored.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.compare(await storage.get(stored.storageKey), PNG)).toBe(0);

    const list = await get('meena.k', '/files?owner=JSV-M-0412').expect(200);
    expect(list.body.owner).toEqual({ type: 'member', no: 'JSV-M-0412' });
    expect(list.body.slots.map((s: { purpose: string }) => s.purpose)).toEqual(['member_photo', 'member_signature', 'member_aadhaar', 'member_pan', 'member_closure_request']);
    expect(list.body.slots[0]).toMatchObject({ label: 'Passport-size photograph', accepts: 'JPG or PNG · max 2 MB', required: true, multiple: false, canUpload: true, files: [{ id: r.body.id }] });

    const c = await get('meena.k', `/files/${r.body.id}/content`).buffer(true).expect(200);
    expect(c.headers['content-type']).toBe('image/png');
    expect(c.headers['content-disposition']).toBe('inline; filename="ramesh photo.png"');
    expect(c.headers['cache-control']).toBe('private, no-store');
    expect(Buffer.compare(c.body as Buffer, PNG)).toBe(0);
    expect((await get('meena.k', `/files/${r.body.id}/content?download=1`).expect(200)).headers['content-disposition']).toBe('attachment; filename="ramesh photo.png"');
    expect((await get('meena.k', `/files/${r.body.id}`).expect(200)).body.id).toBe(r.body.id);

    const again = await upload('meena.k', 'member_photo', JPG, { owner: 'JSV-M-0412', name: 'new.jpg' }).expect(201);
    expect((await row(r.body.id)).status).toBe('replaced');
    const after = await get('meena.k', '/files?owner=JSV-M-0412').expect(200);
    expect(after.body.slots[0].files.map((f: { id: string }) => f.id)).toEqual([again.body.id]);
    const [a] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'file.uploaded'), eq(auditLog.recordId, 'JSV-M-0412')));
    expect(a).toMatchObject({ module: 'files', actorName: cashier.fullName });
  });

  it('refuses files that are the wrong type (by their bytes), too large, missing, or for the wrong record', async () => {
    const wrong = await upload('meena.k', 'member_aadhaar', EXE, { owner: 'JSV-M-0412', name: 'aadhaar.pdf' }).expect(400);
    expect(wrong.body.fieldErrors).toEqual({ file: 'Aadhaar card must be PDF, JPG or PNG.' });
    expect((await upload('meena.k', 'member_photo', PDF, { owner: 'JSV-M-0412' }).expect(400)).body.fieldErrors.file).toBe('Passport-size photograph must be JPG or PNG.');
    expect((await upload('meena.k', 'member_pan', big(2 * 1024 * 1024 + 10), { owner: 'JSV-M-0412' }).expect(400)).body.fieldErrors.file).toBe('The file is larger than 2 MB.');
    const huge = await upload('meena.k', 'loan_income_proof', big(5 * 1024 * 1024 + 100)).expect(413);
    expect(huge.body).toMatchObject({ code: 'FILE_TOO_LARGE', message: 'The file is larger than 5 MB.' });
    expect((await upload('meena.k', 'member_pan', null, { owner: 'JSV-M-0412' }).expect(400)).body.fieldErrors).toEqual({ file: 'Choose a file to upload' });
    await upload('meena.k', 'lottery_ticket', PDF).expect(400);
    expect((await upload('meena.k', 'loan_application', PDF, { owner: 'JSV-M-0412' }).expect(400)).body.fieldErrors.owner).toBe('Signed application form belongs to a loan');
    await upload('meena.k', 'member_pan', PDF, { owner: 'JSV-M-9999' }).expect(404);
    expect((await upload('meena.k', 'member_pan', PDF, { owner: 'TXN-200001' }).expect(400)).body.fieldErrors.owner).toBe('Use a member ID, loan number or staff ID');
    expect(await t.db.select().from(files)).toHaveLength(0); // nothing stored for refused uploads
  });

  it('who may upload and view: member documents, loan documents, staff documents, your own profile photo', async () => {
    await upload('sandeep.r', 'member_pan', PDF, { owner: 'JSV-M-0412' }).expect(403); // recovery agent: members view only
    const pan = await upload('pooja.r', 'member_pan', PDF, { owner: 'JSV-M-0412' }).expect(201); // data entry: members VCE
    await get('sandeep.r', `/files/${pan.body.id}/content`).expect(200); // can view members
    await get('sandeep.r', '/files?owner=JSV-M-0412').expect(200);

    const f = factories(t.db, ref);
    const [m] = await t.db.select().from(members).where(eq(members.memberNo, 'JSV-M-0412'));
    const { loan } = await f.loan(m.id, { issuedOn: '2026-10-12', firstDue: '2026-11-05' });
    const agreement = await upload('sunita.b', 'loan_agreement', PDF, { owner: loan.loanNo }).expect(201);
    expect((await row(agreement.body.id)).storageKey).toBe(`loans/2026/11/${agreement.body.id}.pdf`);
    await upload('meena.k', 'loan_agreement', PDF, { owner: loan.loanNo }).expect(403); // cashier: loans view only
    await get('meena.k', `/files/${agreement.body.id}/content`).expect(200);
    await get('pooja.r', `/files/${agreement.body.id}/content`).expect(403); // data entry: no loans
    await get('pooja.r', `/files?owner=${loan.loanNo}`).expect(403);

    await upload('meena.k', 'staff_aadhaar', PDF, { owner: cashier.staffNo }).expect(403); // only the super admin
    const sa = await upload('krishna.v', 'staff_aadhaar', PDF, { owner: cashier.staffNo }).expect(201);
    await get('meena.k', `/files/${sa.body.id}/content`).expect(200); // her own
    await get('pooja.r', `/files/${sa.body.id}/content`).expect(403);

    await upload('pooja.r', 'profile_photo', PNG, { owner: cashier.staffNo }).expect(403); // not someone else's
    const me = await upload('meena.k', 'profile_photo', PNG, { owner: 'me' }).expect(201);
    expect((await get('meena.k', '/me/profile').expect(200)).body.photoUrl).toBe(`/api/v1/files/${me.body.id}/content`);
    await get('pooja.r', `/files/${me.body.id}/content`).expect(200); // photos show next to names
    await send('pooja.r', 'delete', `/files/${me.body.id}`).expect(403);
    expect((await send('meena.k', 'delete', `/files/${me.body.id}`).expect(200)).body).toEqual({ deleted: true });
    expect((await get('meena.k', '/me/profile').expect(200)).body.photoUrl).toBeNull();
    await get('meena.k', `/files/${me.body.id}/content`).expect(404);
    await get('meena.k', '/files/not-a-uuid').expect(400);
  });

  it('every view of an Aadhaar or PAN copy is written to the audit log (photos are not)', async () => {
    const aadhaar = await upload('meena.k', 'member_aadhaar', PDF, { owner: 'JSV-M-0412' }).expect(201);
    const photo = await upload('meena.k', 'member_photo', PNG, { owner: 'JSV-M-0412' }).expect(201);
    await get('sandeep.r', `/files/${aadhaar.body.id}/content`).expect(200);
    await get('sandeep.r', `/files/${aadhaar.body.id}/content?download=1`).expect(200);
    await get('sandeep.r', `/files/${photo.body.id}/content`).expect(200);
    const views = await t.db.select().from(auditLog).where(eq(auditLog.action, 'file.viewed'));
    expect(views).toHaveLength(2);
    expect(views[0]).toMatchObject({ module: 'files', recordType: 'file', recordId: aadhaar.body.id, after: { purpose: 'member_aadhaar', name: 'document.pdf', download: false } });
  });

  it('uploads on an unsaved form wait (pending) and are attached when the member is registered', async () => {
    const photo = await upload('meena.k', 'member_photo', PNG, { name: 'photo.png' }).expect(201);
    const aadhaar = await upload('meena.k', 'member_aadhaar', PDF).expect(201);
    const someoneElses = await upload('pooja.r', 'member_pan', PDF).expect(201);
    expect(photo.body.status).toBe('pending');
    await get('pooja.r', `/files/${photo.body.id}/content`).expect(403); // only the uploader sees a pending file

    const bad = await send('meena.k', 'post', '/members', { ...member, documents: { photo: photo.body.id, pan: someoneElses.body.id } }).expect(400);
    expect(bad.body.fieldErrors).toEqual({ 'documents.member_pan': 'Upload the file again' });
    const wrongSlot = await send('meena.k', 'post', '/members', { ...member, documents: { signature: photo.body.id } }).expect(400);
    expect(wrongSlot.body.fieldErrors).toEqual({ 'documents.member_signature': 'That file was uploaded as Passport-size photograph' });

    const reg = await send('meena.k', 'post', '/members', { ...member, documents: { photo: photo.body.id, aadhaar: aadhaar.body.id } }).expect(201);
    const no = reg.body.member.memberNo;
    expect(reg.body.member.photoUrl).toBe(`/api/v1/files/${photo.body.id}/content`);
    expect(await row(photo.body.id)).toMatchObject({ status: 'active', ownerType: 'member' });
    const list = await get('meena.k', `/files?owner=${no}`).expect(200);
    expect(list.body.slots.find((s: { purpose: string }) => s.purpose === 'member_aadhaar').files[0].id).toBe(aadhaar.body.id);
    // Attached once: it can't be attached to another member.
    const twice = await send('meena.k', 'post', '/members', { ...member, mobile: '9811045673', aadhaar: '4521 8890 7732', pan: 'abcps1235k', documents: { photo: photo.body.id } }).expect(400);
    expect(twice.body.fieldErrors).toEqual({ 'documents.member_photo': 'That file is already attached elsewhere' });
  });

  it('a new loan carries its application form and several income proofs', async () => {
    const f = factories(t.db, ref);
    const g1 = await f.member({ name: 'Sunita Devi', no: 'JSV-M-1002' });
    await f.account(g1.id, { product: 'FD', balance: 1_00_000, no: 'FD-1002-01' });
    const g2 = await f.member({ name: 'Mohan Lal', no: 'JSV-M-1003' });
    await f.account(g2.id, { product: 'SB', balance: 60_000, no: 'SB-1003' });
    const form = await upload('sunita.b', 'loan_application', PDF).expect(201);
    const slip1 = await upload('sunita.b', 'loan_income_proof', JPG, { name: 'slip-oct.jpg' }).expect(201);
    const slip2 = await upload('sunita.b', 'loan_income_proof', PDF, { name: 'slip-sep.pdf' }).expect(201);
    const loan = await send('sunita.b', 'post', '/loans', {
      memberNo: 'JSV-M-0412', schemeCode: 'PERSONAL', purpose: 'Shop repairs', amountPaise: 50_000_00, tenureMonths: 12, emiDay: 5, guarantors: ['JSV-M-1002', 'JSV-M-1003'], submit: false,
      documents: { applicationForm: form.body.id, incomeProof: [slip1.body.id, slip2.body.id] },
    }).expect(201);
    const docs = await get('sunita.b', `/files?owner=${loan.body.loanNo}`).expect(200);
    const slot = (p: string) => docs.body.slots.find((s: { purpose: string }) => s.purpose === p);
    expect(slot('loan_application').files).toHaveLength(1);
    expect(slot('loan_income_proof').files.map((x: { name: string }) => x.name).sort()).toEqual(['slip-oct.jpg', 'slip-sep.pdf']);
    expect(slot('loan_agreement')).toMatchObject({ files: [], required: true, canUpload: true });
    // Saving the draft again with a third proof adds it; the first two stay.
    const slip3 = await upload('sunita.b', 'loan_income_proof', PDF, { name: 'itr.pdf' }).expect(201);
    await send('sunita.b', 'patch', `/loans/${loan.body.loanNo}`, { memberNo: 'JSV-M-0412', schemeCode: 'PERSONAL', purpose: 'Shop repairs', amountPaise: 50_000_00, tenureMonths: 12, emiDay: 5, guarantors: ['JSV-M-1002', 'JSV-M-1003'], submit: false, documents: { incomeProof: [slip3.body.id] } }).expect(200);
    expect(slot('loan_income_proof').files.length + 1).toBe((await get('sunita.b', `/files?owner=${loan.body.loanNo}`)).body.slots.find((s: { purpose: string }) => s.purpose === 'loan_income_proof').files.length);
  });

  it('Add staff attaches the Aadhaar and PAN copies; the hourly clean-up deletes uploads that were never saved', async () => {
    const aadhaar = await upload('krishna.v', 'staff_aadhaar', PDF).expect(201);
    const pan = await upload('krishna.v', 'staff_pan', PDF).expect(201);
    const orphan = await upload('krishna.v', 'staff_photo', PNG).expect(201);
    const created = await send('krishna.v', 'post', '/staff', {
      fullName: 'Rohit Mehra', fatherName: 'Sushil Mehra', dateOfBirth: '1992-03-12', gender: 'male', mobile: '9873321450', email: 'rohit.mehra@jsk.test', aadhaar: '345678901234', pan: 'ABCPM1234K',
      address: 'H.No. 5, Rohini, Delhi – 110085', role: 'CASHIER', branchId: ref.branches.HO, reportsToStaffId: admin.id, joiningDate: '2026-11-15', employmentType: 'probation', username: 'rohit.m', loginHours: 'tue_sun_10_19',
      officeNetworkOnly: false, dailyLimitPaise: 100_000_00, maxSinglePaise: 50_000_00, limitCounts: { deposits: true, withdrawals: true, emis: true, fees: true, transfers: false }, canRequestMore: true,
      documents: { aadhaar: aadhaar.body.id, pan: pan.body.id },
    }).expect(201);
    const docs = await get('krishna.v', `/files?owner=${created.body.staff.staffNo}`).expect(200);
    expect(docs.body.slots.find((s: { purpose: string }) => s.purpose === 'staff_aadhaar').files).toHaveLength(1);
    expect(docs.body.slots.find((s: { purpose: string }) => s.purpose === 'staff_pan').files).toHaveLength(1);
    t.clock.set('2026-11-13T12:30:00+05:30');
    expect(await t.app.get(FilesService).cleanup()).toEqual({ deleted: 1 });
    expect((await row(orphan.body.id)).status).toBe('deleted');
    await expect(storage.get((await row(orphan.body.id)).storageKey)).rejects.toThrow();
  });

  it('if the bytes are missing from storage the screen gets a clear message; the storage check reports the folder', async () => {
    const r = await upload('meena.k', 'member_signature', PNG, { owner: 'JSV-M-0412' }).expect(201);
    await storage.delete((await row(r.body.id)).storageKey);
    const gone = await get('meena.k', `/files/${r.body.id}/content`).expect(502);
    expect(gone.body).toMatchObject({ code: 'FILE_UNAVAILABLE' });
    expect(await t.app.get(FilesService).storageOk()).toBe(true);
    expect(storage.driver).toBe('local');
  });

  it('the S3 driver works against S3Mock (the local stand-in for Amazon S3), and the app runs on it', async () => {
    const s3 = new S3Storage('jsk-crm-test-files', { region: 'ap-south-1', endpoint: process.env.S3MOCK_URL ?? 'http://localhost:9090', forcePathStyle: true, accessKeyId: 'local', secretAccessKey: 'local' });
    expect(await s3.check()).toBe(true);
    await s3.put('kyc/2026/11/probe.pdf', PDF, 'application/pdf');
    expect(Buffer.compare(await s3.get('kyc/2026/11/probe.pdf'), PDF)).toBe(0);
    await s3.delete('kyc/2026/11/probe.pdf');
    await expect(s3.get('kyc/2026/11/probe.pdf')).rejects.toThrow();
    s3.destroy();

    Object.assign(process.env, { STORAGE_DRIVER: 's3', S3_BUCKET: 'jsk-crm-test-files', S3_ENDPOINT: process.env.S3MOCK_URL ?? 'http://localhost:9090', S3_FORCE_PATH_STYLE: 'true', S3_ACCESS_KEY_ID: 'local', S3_SECRET_ACCESS_KEY: 'local' });
    const onS3 = await createTestApp({ now: '2026-11-12T12:00:00+05:30' });
    process.env.STORAGE_DRIVER = 'local';
    try {
      expect(onS3.app.get<FileStorage>(FILE_STORAGE).driver).toBe('s3');
      const cookie = await signIn(onS3, 'meena.k');
      const r = await onS3.request().post('/api/v1/files').set('Cookie', cookie).field('purpose', 'member_signature').field('owner', 'JSV-M-0412').attach('file', JPG, 'sign.jpg').expect(201);
      const c = await onS3.request().get(`/api/v1/files/${r.body.id}/content`).set('Cookie', cookie).buffer(true).expect(200);
      expect(Buffer.compare(c.body as Buffer, JPG)).toBe(0);
      expect(await onS3.app.get(FilesService).storageOk()).toBe(true);
    } finally {
      await onS3.close();
    }
  });
});
