/**
 * `npm run db:seed` — reference data (roles, permissions, branches, schemes), the test staff
 * accounts, and demo members/accounts/loans/transactions relative to today.
 * Safe to re-run: reference data is upserted; staff and demo data are only added to an empty DB.
 */
import { config } from 'dotenv';
import { Pool } from 'pg';
import { sql } from 'drizzle-orm';
import { dateInZone } from '../../common/dates';
import { parseEnv } from '../../config/env';
import { createDb } from '../db.module';
import { seedDemo } from './demo';
import { seedReference } from './reference';
import { SEED_STAFF, seedStaff } from './staff';

async function main() {
  config({ quiet: true });
  const env = parseEnv(process.env);
  if (env.NODE_ENV === 'production') throw new Error('db:seed creates test accounts and demo data; it is disabled in production');
  const password = process.env.SEED_STAFF_PASSWORD || 'Jsk@12345';
  const pool = new Pool({ connectionString: env.DATABASE_URL, max: 2 });
  const db = createDb(pool);
  try {
    const ref = await seedReference(db);
    console.log('Reference data: roles, permissions, branches, loan schemes ✔');

    const staffIds = await seedStaff(db, ref, password, env.FIELD_ENCRYPTION_KEY);
    if (Object.keys(staffIds).length) {
      console.log(`\nTest staff accounts (password for all: ${password}; OTP in mock mode: ${env.OTP_MOCK_CODE}):`);
      for (const s of SEED_STAFF) console.log(`  ${s.username.padEnd(10)} ${s.staffNo}  ${s.role}`);
    } else {
      console.log('Staff accounts already exist (skipped).');
    }

    const [{ count }] = (await db.execute<{ count: string }>(sql`select count(*) from members`)).rows;
    if (Number(count) === 0 && Object.keys(staffIds).length) {
      const today = dateInZone(new Date(), env.APP_TIMEZONE);
      const r = await seedDemo(db, ref, staffIds, today, env.FIELD_ENCRYPTION_KEY);
      console.log(`\nDemo data for ${today}: ${r.members} members, ${r.accounts} accounts, ${r.loans} loans, ${r.transactions} transactions ✔`);
    } else {
      console.log('Members already exist (demo data skipped). Use `npm run db:reset` for a fresh start.');
    }
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
