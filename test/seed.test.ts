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
    await seedDemo(t.db, ref, staffIds, '2026-11-12');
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
});
