import { Pool } from 'pg';

/** The audit log is evidence: once written, a row can never be changed or removed. */
describe('audit_log is append-only (database trigger)', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  afterAll(() => pool.end());

  it('allows inserts', async () => {
    const { rows } = await pool.query(
      `insert into audit_log (id, actor_type, action, module) values (gen_random_uuid(), 'system', 'test.insert', 'test') returning id`,
    );
    expect(rows).toHaveLength(1);
  });

  it('rejects updates', async () => {
    await expect(pool.query(`update audit_log set action = 'tampered'`)).rejects.toThrow(/append-only/);
  });

  it('rejects deletes', async () => {
    await expect(pool.query(`delete from audit_log`)).rejects.toThrow(/append-only/);
  });
});
