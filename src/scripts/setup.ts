/**
 * `npm run setup` — first run on a new server (production included). Idempotent: safe to run on every deploy.
 *
 * 1. Applies the database migrations.
 * 2. Loads the reference data (roles and permissions, branches, loan and deposit schemes, society settings, ledger heads).
 * 3. Creates the first super admin when there is no staff yet, from SETUP_ADMIN_* (the password is temporary: it must be
 *    changed at the first sign-in, within 7 days).
 *
 * \`npm run setup -- --demo\` (test deployments only) instead loads the 12 demo staff and the demo members, accounts and
 * loans. Sign-in codes go by email, so every demo staff member gets a plus-address of DEMO_STAFF_EMAIL
 * (owner@example.com → owner+krishna.v@example.com) and the password SETUP_DEMO_PASSWORD.
 */
import { config } from 'dotenv';
import { count, eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { dateInZone } from '../common/dates';
import { parseEnv } from '../config/env';
import { createDb } from '../db/db.module';
import { runMigrations } from '../db/migrator';
import { seedDemo } from '../db/seed/demo';
import { seedReference } from '../db/seed/reference';
import { SEED_STAFF, seedStaff } from '../db/seed/staff';
import { hashPassword } from '../modules/auth/password';
import { members } from '../modules/members/members.schema';
import { staff, staffCredentials } from '../modules/staff/staff.schema';

const need = (name: string) => {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is required`);
  return v;
};
const strongEnough = (pw: string, name: string) => {
  if (pw.length < 10 || !/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/\d/.test(pw)) throw new Error(`${name} needs 10+ characters with upper and lower case letters and a digit`);
};
const plus = (email: string, tag: string) => {
  const [local, domain] = email.split('@');
  if (!local || !domain) throw new Error('DEMO_STAFF_EMAIL must be an email address');
  return `${local}+${tag}@${domain}`;
};

async function main() {
  config({ quiet: true });
  const env = parseEnv(process.env);
  const demo = process.argv.includes('--demo');
  const pool = new Pool({ connectionString: env.DATABASE_URL, max: 2 });
  const db = createDb(pool);
  try {
    await runMigrations(pool);
    console.log('Migrations applied ✔');
    const ref = await seedReference(db);
    console.log('Reference data: roles, permissions, branches, schemes, settings, ledger heads ✔');

    const [{ n }] = await db.select({ n: count() }).from(staff);
    if (demo) {
      const owner = need('DEMO_STAFF_EMAIL');
      const password = need('SETUP_DEMO_PASSWORD');
      strongEnough(password, 'SETUP_DEMO_PASSWORD');
      const ids = await seedStaff(db, ref, password, env.FIELD_ENCRYPTION_KEY);
      for (const s of SEED_STAFF) if (ids[s.username]) await db.update(staff).set({ email: plus(owner, s.username) }).where(eq(staff.id, ids[s.username]));
      console.log(`Demo staff (${SEED_STAFF.length}): sign in with the username and SETUP_DEMO_PASSWORD; codes go to ${plus(owner, '<username>')}`);
      const [{ m }] = await db.select({ m: count() }).from(members);
      if (m === 0) {
        const r = await seedDemo(db, ref, ids, dateInZone(new Date(), env.APP_TIMEZONE), env.FIELD_ENCRYPTION_KEY);
        console.log(`Demo data: ${r.members} members, ${r.accounts} accounts, ${r.loans} loans, ${r.transactions} transactions ✔`);
      } else console.log('Members already exist: demo data skipped.');
      return;
    }

    if (n > 0) {
      console.log('Staff already exist: no new super admin created.');
      return;
    }
    const password = need('SETUP_ADMIN_PASSWORD');
    strongEnough(password, 'SETUP_ADMIN_PASSWORD');
    const [admin] = await db
      .insert(staff)
      .values({
        staffNo: 'STF-001',
        username: need('SETUP_ADMIN_USERNAME').toLowerCase(),
        fullName: need('SETUP_ADMIN_NAME'),
        email: need('SETUP_ADMIN_EMAIL').toLowerCase(),
        mobile: need('SETUP_ADMIN_MOBILE'),
        roleCode: 'SUPER_ADMIN',
        branchId: ref.branches.HO,
        status: 'active',
        joiningDate: dateInZone(new Date(), env.APP_TIMEZONE),
        employmentType: 'permanent',
      })
      .returning();
    await db.insert(staffCredentials).values({ staffId: admin.id, passwordHash: await hashPassword(password), mustChange: true, tempPasswordExpiresAt: new Date(Date.now() + 7 * 86_400_000) });
    console.log(`Super admin ${admin.username} (${admin.staffNo}) created: sign in, then change the temporary password ✔`);
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
