/** `npm run db:migrate` — applies pending SQL migrations to DATABASE_URL. */
import { config } from 'dotenv';
import { Pool } from 'pg';
import { parseEnv } from '../config/env';
import { runMigrations } from './migrator';

async function main() {
  config({ quiet: true });
  const env = parseEnv(process.env);
  const pool = new Pool({ connectionString: env.DATABASE_URL, max: 1 });
  try {
    await runMigrations(pool);
    console.log('Migrations applied.');
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
