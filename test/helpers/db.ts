import { sql } from 'drizzle-orm';
import type { Db } from '../../src/db/db.module';
import { seedReference, type ReferenceIds } from '../../src/db/seed/reference';

/** Empties every table (TRUNCATE skips the audit trigger) and re-adds roles, branches, schemes. */
export async function resetDb(db: Db): Promise<ReferenceIds> {
  const { rows } = await db.execute<{ tablename: string }>(sql`select tablename from pg_tables where schemaname = 'public'`);
  if (rows.length) {
    await db.execute(sql.raw(`truncate table ${rows.map((r) => `"${r.tablename}"`).join(', ')} restart identity cascade`));
    await db.execute(sql`alter sequence if exists txn_no_seq restart with 200001`);
  }
  return seedReference(db);
}
