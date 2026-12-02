/**
 * Once per `npm test` run: wipe the test database and apply every migration, so each run
 * starts from the exact schema the app will use in production.
 */
import { Pool } from 'pg';
import { runMigrations } from '../../src/db/migrator';
import { applyTestEnv } from './test-env';

export default async function setup() {
  applyTestEnv();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    await pool.query('DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;');
    await runMigrations(pool);
  } finally {
    await pool.end();
  }
}
