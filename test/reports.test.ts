import { and, eq } from 'drizzle-orm';
import type { ReferenceIds } from '../src/db/seed/reference';
import { FILE_STORAGE, type FileStorage } from '../src/infra/storage/storage';
import { accountFdTerms } from '../src/modules/accounts/accounts.schema';
import { auditLog } from '../src/modules/audit/audit.schema';
import { PostingService } from '../src/modules/cash/posting.service';
import { files } from '../src/modules/files/files.schema';
import { REPORTS } from '../src/modules/reports/report-catalogue';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { factories } from './helpers/factories';
import { limitsNotEnforced } from './helpers/limits';
import { createStaff, signIn, type TestStaff } from './helpers/staff';

/**
 * Reports & exports (PRD §5.26, §12; DEC-12): the library with "Last run", CSV reports from the ledger
 * and the registers, each run stored as a file (S3 exports/) and recorded, every download and every
 * screen export in the audit log.
 */
describe('Reports and exports', () => {
  let t: TestApp;
  let ref: ReferenceIds;
  let admin: TestStaff;
  let accountant: TestStaff;
  const cookies: Record<string, string> = {};
  let memberId: string;

  const get = (who: string, path: string) => t.request().get(`/api/v1${path}`).set('Cookie', cookies[who]);
  const run = (who: string, code: string, params: object = {}) => t.request().post(`/api/v1/reports/${code}/runs`).set('Cookie', cookies[who]).send(params);
  const csvOf = async (who: string, url: string) => (await t.request().get(url).set('Cookie', cookies[who]).buffer(true).parse((res, cb) => {
    let d = '';
    res.on('data', (c: Buffer) => (d += c.toString('utf8')));
    res.on('end', () => cb(null, d));
  }).expect(200)).body as string;
  const lines = (csv: string) => csv.trim().split('\n');

  beforeAll(async () => (t = await createTestApp({ now: '2026-11-12T15:00:00+05:30' })));
  afterAll(() => t.close());
  beforeEach(async () => {
    t.clock.set('2026-11-12T15:00:00+05:30');
    ref = await resetDb(t.db);
    await limitsNotEnforced(t.db);
    admin = await createStaff(t.db, ref, { role: 'SUPER_ADMIN', username: 'krishna.v' });
    accountant = await createStaff(t.db, ref, { role: 'ACCOUNTANT', username: 'neha.g' });
    await createStaff(t.db, ref, { role: 'CASHIER', username: 'meena.k' });
    await createStaff(t.db, ref, { role: 'DATA_ENTRY', username: 'pooja.r' });
    for (const u of ['krishna.v', 'neha.g', 'meena.k', 'pooja.r']) cookies[u] = await signIn(t, u);
    const f = factories(t.db, ref);
    const m = await f.member({ name: 'Ramesh Kumar Gupta', no: 'JSV-M-0412' });
    memberId = m.id;
    await f.account(m.id, { product: 'SB', balance: 0, no: 'SB-0412' });
    await f.account(m.id, { product: 'SHARE', balance: 2_500, no: 'SH-0412' });
    // Real postings, so the ledger has them: ₹5,000 cash into savings, a ₹100 fee.
    await t.request().post('/api/v1/transactions').set('Cookie', cookies['meena.k']).send({ kind: 'deposit', accountNo: 'SB-0412', amountPaise: 5_000_00, mode: 'cash' }).expect(201);
    const actor = { staffId: admin.id, branchId: ref.branches.HO, name: admin.fullName, role: 'SUPER_ADMIN' };
    await t.app.get(PostingService).post({ type: 'fee', mode: 'cash', amountPaise: 100_00, memberId: m.id, narration: 'Passbook fee' }, actor, {});
  });

  it('the library lists 16 reports with where each opens, what its download asks for and the last run', async () => {
    const c = await get('neha.g', '/reports').expect(200);
    expect(c.body.categories).toEqual(['Daily', 'Loans', 'Deposits & members', 'Accounts & audit']);
    expect(c.body.reports).toHaveLength(16);
    expect(c.body.reports.find((x: { code: string }) => x.code === 'trial-balance')).toMatchObject({ title: 'Trial balance', screen: null, downloadable: true, lastRun: null, params: [{ name: 'date', label: 'As on' }] });
    expect(c.body.reports.find((x: { code: string }) => x.code === 'audit-log')).toMatchObject({ screen: '/audit-log', downloadable: false });
    await run('neha.g', 'trial-balance').expect(201);
    const after = await get('neha.g', '/reports').expect(200);
    expect(after.body.reports.find((x: { code: string }) => x.code === 'trial-balance').lastRun).toMatchObject({ at: '12 Nov 2026, 3:00 PM', by: accountant.fullName, rows: 13 });
  });

  it('trial balance, profit & loss and balance sheet come from the ledger and agree with each other', async () => {
    const tb = await run('neha.g', 'trial-balance', { date: '2026-11-12' }).expect(201);
    expect(tb.body).toMatchObject({ code: 'trial-balance', title: 'Trial balance', status: 'done', fileName: 'trial-balance-2026-11-12.csv', params: { date: '2026-11-12' }, by: accountant.fullName });
    const tbCsv = await csvOf('neha.g', tb.body.url);
    const tbLines = lines(tbCsv);
    expect(tbLines[0]).toBe('Code,Ledger head,Type,Debit (₹),Credit (₹)');
    expect(tbLines).toContain('CASH,Cash in hand,asset,5100,');
    expect(tbLines).toContain('SB,Member savings,liability,,5000');
    expect(tbLines).toContain('FEE_INCOME,Fees and charges,income,,100');
    expect(tbLines[tbLines.length - 1]).toBe(',Total,,5100,5100');

    const pl = await run('neha.g', 'profit-loss').expect(201);
    expect(pl.body.params).toEqual({ from: '2026-04-01', to: '2026-11-12' });
    const plLines = lines(await csvOf('neha.g', pl.body.url));
    expect(plLines).toContain('Income,Fees and charges,100');
    expect(plLines[plLines.length - 1]).toBe('Result,Net surplus,100');

    const bs = lines(await csvOf('neha.g', (await run('neha.g', 'balance-sheet').expect(201)).body.url));
    expect(bs).toContain('Liabilities & capital,Member savings,5000');
    expect(bs).toContain('Liabilities & capital,Surplus (income − expenses to date),100');
    expect(bs).toContain('Liabilities & capital,Total,5100');
    expect(bs).toContain('Assets,Total,5100');

    // Before the postings (a day earlier) everything is zero.
    const earlier = lines(await csvOf('neha.g', (await run('neha.g', 'trial-balance', { date: '2026-11-11' }).expect(201)).body.url));
    expect(earlier[earlier.length - 1]).toBe(',Total,,0,0');
  });

  it('registers: share capital, overdue & NPA ageing, disbursements, FD maturity, member statement', async () => {
    const f = factories(t.db, ref);
    const shares = lines(await csvOf('neha.g', (await run('neha.g', 'share-capital').expect(201)).body.url));
    expect(shares[1]).toBe('JSV-M-0412,Ramesh Kumar Gupta,active,SH-0412,25,2500');

    const borrower = await f.member({ name: 'Harish Kumar', no: 'JSV-M-1066' });
    const g = await f.member({ name: 'Sunita Devi', no: 'JSV-M-1002' });
    const { loan } = await f.loan(borrower.id, { issuedOn: '2026-08-12', firstDue: '2026-09-05', paidCount: 1 });
    await f.guarantor(loan.id, g.id);
    const overdue = lines(await csvOf('neha.g', (await run('neha.g', 'overdue-npa').expect(201)).body.url));
    expect(overdue[1]).toContain(`${loan.loanNo},JSV-M-1066,Harish Kumar`);
    expect(overdue[1]).toContain(',38,31–90 days,');
    expect(overdue[1]).toContain('Sunita Devi (JSV-M-1002)');

    const disb = await run('neha.g', 'disbursement', { from: '2026-08-01', to: '2026-08-31' }).expect(201);
    expect(lines(await csvOf('neha.g', disb.body.url))[1]).toContain(`${loan.loanNo},JSV-M-1066,Harish Kumar`);
    expect(lines(await csvOf('neha.g', (await run('neha.g', 'disbursement', { from: '2026-09-01', to: '2026-09-30' }).expect(201)).body.url))).toHaveLength(1);

    const ledger = lines(await csvOf('neha.g', (await run('neha.g', 'loan-ledger', { loanNo: loan.loanNo }).expect(201)).body.url));
    expect(ledger[0]).toBe('Date,Txn ID,Receipt,Entry,Mode,Amount (₹),Principal (₹),Interest (₹),Late fee (₹),Balance after (₹),Status');
    expect((await run('neha.g', 'loan-ledger', { loanNo: loan.loanNo }).expect(201)).body.fileName).toBe(`loan-ledger-${loan.loanNo}.csv`);

    const fd = await f.account(memberId, { product: 'FD', balance: 50_000, no: 'FD-0412-01' });
    await t.db.insert(accountFdTerms).values({ accountId: fd.id, principalPaise: 50_000_00, termMonths: 24, maturityDate: '2026-12-20', maturityInstruction: 'renew' });
    expect(lines(await csvOf('neha.g', (await run('neha.g', 'fd-maturity', { days: 30 }).expect(201)).body.url))).toHaveLength(1);
    const in60 = lines(await csvOf('neha.g', (await run('neha.g', 'fd-maturity', { days: 60 }).expect(201)).body.url));
    expect(in60[1]).toContain('FD-0412-01,JSV-M-0412,Ramesh Kumar Gupta');
    expect(in60[1]).toContain(',2026-12-20,Renew');
    await run('neha.g', 'fd-maturity', { days: 45 }).expect(400);

    expect((await run('neha.g', 'member-statement').expect(400)).body.fieldErrors).toEqual({ memberNo: 'Choose the member' });
    expect((await run('neha.g', 'member-statement', { memberNo: 'JSV-M-9999' }).expect(400)).body.fieldErrors).toEqual({ memberNo: 'No member JSV-M-9999' });
    const st = lines(await csvOf('neha.g', (await run('neha.g', 'member-statement', { memberNo: 'jsv-m-0412' }).expect(201)).body.url));
    expect(st.slice(1).map((l) => l.split(',')[3]).sort()).toEqual(['FD-0412-01', 'SB-0412', 'SH-0412']);
  });

  it('every downloadable report runs; the audit log export lives on its screen; dates are checked', async () => {
    for (const r of REPORTS.filter((x) => x.params !== null)) {
      const params = r.code === 'member-statement' ? { memberNo: 'JSV-M-0412' } : {};
      const res = await run('krishna.v', r.code, params);
      expect(res.status, r.code).toBe(201);
      expect(res.body.rows, r.code).toBeGreaterThanOrEqual(0);
    }
    expect((await run('krishna.v', 'audit-log').expect(400)).body.code).toBe('REPORT_SCREEN_ONLY');
    await run('krishna.v', 'lottery').expect(400);
    expect((await run('krishna.v', 'trial-balance', { date: '2026-11-13' }).expect(400)).body.fieldErrors).toEqual({ date: "That day hasn't come yet" });
    expect((await run('krishna.v', 'profit-loss', { from: '2026-11-12', to: '2026-04-01' }).expect(400)).body.fieldErrors).toEqual({ to: 'The end date is before the start date' });
    const day = lines(await csvOf('krishna.v', (await run('krishna.v', 'day-book').expect(201)).body.url));
    expect(day[1]).toContain('Opening cash');
    expect(day[day.length - 1]).toContain('Closing cash,expected');
    const rp = lines(await csvOf('krishna.v', (await run('krishna.v', 'receipts-payments').expect(201)).body.url));
    expect(rp).toContain('Savings,5000,1,0,0,5000,0');
    expect(rp).toContain('Admission & fees,100,1,0,0,100,0');
    expect(rp[rp.length - 1]).toBe('Total,5100,2,0,0,5100,0');
  });

  it('each run is stored as a file in exports/, listed in the history, and logged — generating and downloading', async () => {
    const a = await run('neha.g', 'share-capital').expect(201);
    const b = await run('krishna.v', 'trial-balance').expect(201);
    const [file] = await t.db.select().from(files).where(eq(files.id, a.body.url.split('/')[4]));
    expect(file).toMatchObject({ purpose: 'report_export', ownerType: 'report_run', ownerId: a.body.id, kind: 'csv', status: 'active' });
    expect(file.storageKey).toMatch(/^exports\/2026\/11\/.+\.csv$/);
    expect((await t.app.get<FileStorage>(FILE_STORAGE).get(file.storageKey)).toString('utf8')).toContain('Ramesh Kumar Gupta');

    const h = await get('neha.g', '/reports/runs').expect(200);
    expect(h.body.items.map((i: { code: string }) => i.code)).toEqual(['trial-balance', 'share-capital']);
    expect(h.body.items[0]).toMatchObject({ by: admin.fullName, title: 'Trial balance' });
    expect((await get('neha.g', '/reports/runs?code=share-capital').expect(200)).body.total).toBe(1);

    const exported = await t.db.select().from(auditLog).where(eq(auditLog.action, 'report.exported'));
    expect(exported.map((x) => x.recordId).sort()).toEqual(['share-capital', 'trial-balance']);
    await csvOf('meena.k', b.body.url);
    const [dl] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'report.downloaded'));
    expect(dl).toMatchObject({ module: 'reports', recordType: 'file', after: { purpose: 'report_export', name: 'trial-balance-2026-11-12.csv' } });
  });

  it('only people with reports.view see the library, run reports or download them', async () => {
    const a = await run('neha.g', 'share-capital').expect(201);
    await get('pooja.r', '/reports').expect(403);
    await run('pooja.r', 'share-capital').expect(403);
    await get('pooja.r', '/reports/runs').expect(403);
    await t.request().get(a.body.url).set('Cookie', cookies['pooja.r']).expect(403);
    await get('meena.k', '/reports').expect(200); // cashier: reports V
  });

  it("every screen's CSV export is written to the audit log with its filters", async () => {
    await get('meena.k', '/transactions/export.csv?period=today&mode=cash').expect(200);
    await get('neha.g', '/day-book/export.csv?date=2026-11-12').expect(200);
    const rows = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'export.downloaded'), eq(auditLog.module, 'reports')));
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.recordId?.startsWith('transactions-'))).toMatchObject({ after: { path: '/transactions/export.csv', filters: { period: 'today', mode: 'cash' } } });
    expect(rows.find((r) => r.recordId === 'day-book-2026-11-12.csv')).toBeTruthy();
    // A JSON page is not an export.
    await get('meena.k', '/transactions?period=today').expect(200);
    expect(await t.db.select().from(auditLog).where(eq(auditLog.action, 'export.downloaded'))).toHaveLength(2);
  });
});
