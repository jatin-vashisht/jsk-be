/** `npm run db:reset` — DROPS every table in DATABASE_URL (dev only), then migrate + seed run. */
import { config } from 'dotenv';
import { Pool } from 'pg';
import { parseEnv } from '../config/env';

async function main() {
  config({ quiet: true });
  const env = parseEnv(process.env);
  if (env.NODE_ENV === 'production') throw new Error('db:reset is disabled in production');
  const pool = new Pool({ connectionString: env.DATABASE_URL, max: 1 });
  try {
    await pool.query('DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;');
    console.log(`Dropped all tables in ${new URL(env.DATABASE_URL).pathname.slice(1)}.`);
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
