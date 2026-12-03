import { sql } from 'drizzle-orm';
import { seedDemo } from '../src/db/seed/demo';
import { seedReference } from '../src/db/seed/reference';
import { SEED_STAFF, seedStaff } from '../src/db/seed/staff';
import { createTestApp, type TestApp } from './helpers/app';
import { resetDb } from './helpers/db';
import { signIn } from './helpers/staff';

/**
 * The demo data is what people will look at while testing the frontend, so it must obey the same
 * money rules the real system will: balances equal their transactions, loans equal their repayments.
 */
describe('demo seed data', () => {
  let t: TestApp;
  const q = async <T>(query: ReturnType<typeof sql>) => (await t.db.execute(query)).rows as T[];

  beforeAll(async () => {
    t = await createTestApp();
    const ref = await resetDb(t.db);
    const staffIds = await seedStaff(t.db, ref, 'Jsk@12345', process.env.FIELD_ENCRYPTION_KEY!);
    await seedDemo(t.db, ref, staffIds, '2026-11-12', process.env.FIELD_ENCRYPTION_KEY!);
  }, 120_000);
  afterAll(() => t.close());

  it('creates the test staff accounts, and they can sign in', async () => {
    const [{ count }] = await q<{ count: string }>(sql`select count(*) from staff`);
    expect(Number(count)).toBe(SEED_STAFF.length);
    await signIn(t, 'krishna.v', 'Jsk@12345');
    await signIn(t, 'STF-004', 'Jsk@12345');
    await t.request().post('/api/v1/auth/staff/login').send({ login: 'ramesh.c', password: 'Jsk@12345' }).expect(403); // seeded as disabled
  });

  it('is safe to run again (no duplicates, same ids)', async () => {
    const ref = await seedReference(t.db);
    const again = await seedStaff(t.db, ref, 'Jsk@12345', process.env.FIELD_ENCRYPTION_KEY!);
    expect(Object.keys(again)).toHaveLength(SEED_STAFF.length);
    const [{ count }] = await q<{ count: string }>(sql`select count(*) from staff`);
    expect(Number(count)).toBe(SEED_STAFF.length);
  });

  it('every account balance equals the sum of its completed transactions', async () => {
    const bad = await q<{ account_no: string }>(sql`
      select a.account_no from accounts a
      left join transactions t on t.account_id = a.id and t.status = 'completed'
      group by a.id
      having a.balance_paise <> coalesce(sum(case when t.direction = 'in' then t.amount_paise else -t.amount_paise end), 0)`);
    expect(bad).toEqual([]);
  });

  it('every active loan: principal outstanding = principal − principal repaid', async () => {
    const bad = await q<{ loan_no: string }>(sql`
      select l.loan_no from loans l left join loan_allocations la on la.loan_id = l.id
      where l.status = 'active'
      group by l.id having l.principal_outstanding_paise <> l.principal_paise - coalesce(sum(la.principal_paise), 0)`);
    expect(bad).toEqual([]);
  });

  it('the ledger agrees: one entry per transaction, every account balance = its ledger, debits = credits', async () => {
    const [r] = await q<{ txns: string; entries: string; debits: string; credits: string }>(sql`
      select (select count(*) from transactions) as txns,
             (select count(*) from journal_entries) as entries,
             (select sum(debit_paise) from journal_lines) as debits,
             (select sum(credit_paise) from journal_lines) as credits`);
    expect(Number(r.entries)).toBe(Number(r.txns));
    expect(Number(r.debits)).toBe(Number(r.credits));
    const bad = await q(sql`
      select a.account_no, a.balance_paise, coalesce(sum(l.credit_paise - l.debit_paise), 0) as ledger
      from accounts a left join journal_lines l on l.account_id = a.id
      group by a.id having a.balance_paise <> coalesce(sum(l.credit_paise - l.debit_paise), 0)`);
    expect(bad).toEqual([]);
    const [terms] = await q<{ rd: string; rd_terms: string; fd: string; fd_terms: string }>(sql`
      select (select count(*) from accounts where product = 'RD') as rd, (select count(*) from account_rd_terms) as rd_terms,
             (select count(*) from accounts where product = 'FD') as fd, (select count(*) from account_fd_terms) as fd_terms`);
    expect(terms.rd_terms).toBe(terms.rd);
    expect(terms.fd_terms).toBe(terms.fd);
  });

  it('a receipt number is one document: one day, never reused (reprints and reversals go by receipt)', async () => {
    const [r] = await q<{ shared: string; missing: string }>(sql`
      select (select count(*) from (select receipt_no from transactions group by receipt_no having count(distinct business_date) > 1 or count(distinct member_id) > 1) x) as shared,
             (select count(*) from transactions where receipt_no is null) as missing`);
    expect(Number(r.shared)).toBe(0);
    expect(Number(r.missing)).toBe(0);
  });

  it('every paid instalment has exactly one EMI receipt with an allocation', async () => {
    const [r] = await q<{ paid: string; allocs: string; emis: string }>(sql`
      select (select count(*) from loan_installments where paid_paise = emi_paise) as paid,
             (select count(*) from loan_allocations) as allocs,
             (select count(*) from transactions where type = 'emi') as emis`);
    expect(Number(r.allocs)).toBe(Number(r.paid));
    expect(Number(r.emis)).toBe(Number(r.paid));
  });

  it('only issued loans have disbursals, and nothing is dated in the future', async () => {
    const [r] = await q<{ bad_disb: string; future: string }>(sql`
      select (select count(*) from transactions t join loans l on l.id = t.loan_id where t.type = 'disbursal' and l.issued_on is null) as bad_disb,
             (select count(*) from transactions where business_date > '2026-11-12') as future`);
    expect(Number(r.bad_disb)).toBe(0);
    expect(Number(r.future)).toBe(0);
  });

  it('gives every dashboard card something to show, with consistent totals', async () => {
    const cookie = await signIn(t, 'krishna.v', 'Jsk@12345');
    const get = async (p: string) => (await t.request().get(`/api/v1/dashboard${p}`).set('Cookie', cookie).expect(200)).body;
    const [summary, portfolio, emis, recent, flows] = await Promise.all([get('/summary'), get('/portfolio'), get('/emis-due'), get('/recent-transactions'), get('/flows?range=1y')]);

    expect(summary.members.total).toBeGreaterThan(70);
    expect(summary.deposits.byProduct.map((p: { product: string }) => p.product)).toEqual(['SB', 'CD', 'RD', 'FD']);
    expect(summary.loans.outstandingPaise).toBe(portfolio.outstandingPaise);
    expect(summary.loans.activeCount).toBe(portfolio.activeLoans);
    expect(portfolio.buckets.reduce((s: number, b: { count: number }) => s + b.count, 0)).toBe(portfolio.activeLoans);
    for (const b of portfolio.buckets) expect(b.count, b.key).toBeGreaterThan(0);
    expect(emis.count).toBeGreaterThan(0);
    expect(recent.totals.entries).toBeGreaterThan(0);
    expect(flows.months.every((m: { collectedPaise: number }) => m.collectedPaise > 0)).toBe(true);
  });

  it('demo members have full profiles (masked KYC, nominee, bank) and every list filter finds someone', async () => {
    const [r] = await q<{ members: string; nominees: string; banks: string; full_aadhaar: string }>(sql`
      select (select count(*) from members) as members,
             (select count(distinct member_id) from member_nominees) as nominees,
             (select count(distinct member_id) from member_bank_accounts where valid_to is null) as banks,
             (select count(*) from members where aadhaar_enc is not null or pan_enc is not null) as full_aadhaar`);
    expect(Number(r.nominees)).toBe(Number(r.members));
    expect(Number(r.banks)).toBe(Number(r.members));
    expect(Number(r.full_aadhaar)).toBe(0); // demo data never holds full identity numbers

    const cookie = await signIn(t, 'meena.k', 'Jsk@12345');
    const get = async (p: string) => (await t.request().get(`/api/v1/members${p}`).set('Cookie', cookie).expect(200)).body;
    const profile = await get('/JSV-M-1006');
    expect(profile.kyc.aadhaarMasked).toMatch(/^XXXX XXXX \d{4}$/);
    expect(profile.kyc.panMasked).toMatch(/^XXXXXX\d{3}[A-Z]$/);
    expect(profile.bank.accountMasked).toMatch(/^XXXX\d{4}$/);
    expect(profile.nominee).toMatchObject({ sharePct: 100 });
    expect(profile.age).toBeGreaterThanOrEqual(18);
    for (const filter of ['?status=pending_approval', '?status=dormant', '?status=deactivated', '?kyc=pending', '?kyc=rekyc_due', '?joined=30d', '?loans=active', '?loans=overdue']) {
      expect((await get(filter)).total, filter).toBeGreaterThan(0);
    }
    const stats = await get('/stats');
    expect(stats.needsAction).toBeGreaterThan(0);
  });
});
