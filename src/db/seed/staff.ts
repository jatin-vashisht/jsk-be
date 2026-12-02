import { hashPassword } from '../../modules/auth/password';
import type { RoleCode } from '../../modules/access/permissions';
import { staff, staffCredentials } from '../../modules/staff/staff.schema';
import type { Db } from '../db.module';
import type { BranchCode, ReferenceIds } from './reference';

/** The staff from the frontend mock (jsk-fe/src/lib/mock/staff.ts), as real accounts for testing. */
export const SEED_STAFF: { staffNo: string; name: string; username: string; role: RoleCode; branch: BranchCode; mobile: string; counter?: string }[] = [
  { staffNo: 'STF-001', name: 'Krishna Verma', username: 'krishna.v', role: 'SUPER_ADMIN', branch: 'HO', mobile: '9811023410' },
  { staffNo: 'STF-002', name: 'Priya Sharma', username: 'priya.s', role: 'BRANCH_MANAGER', branch: 'HO', mobile: '9811023411' },
  { staffNo: 'STF-003', name: 'Ramesh Chauhan', username: 'ramesh.c', role: 'CASHIER', branch: 'BADLI', mobile: '9811023412', counter: 'Counter 2' },
  { staffNo: 'STF-004', name: 'Meena Kumari', username: 'meena.k', role: 'CASHIER', branch: 'HO', mobile: '9811023413', counter: 'Counter 1' },
  { staffNo: 'STF-005', name: 'Rahul Saini', username: 'rahul.s', role: 'CASHIER', branch: 'BADLI', mobile: '9811023414', counter: 'Counter 1' },
  { staffNo: 'STF-006', name: 'Manoj Tiwari', username: 'manoj.t', role: 'CASHIER', branch: 'HO', mobile: '9811023415', counter: 'Counter 2' },
  { staffNo: 'STF-007', name: 'Sandeep Rawat', username: 'sandeep.r', role: 'RECOVERY_AGENT', branch: 'FN', mobile: '9811023416' },
  { staffNo: 'STF-008', name: 'Neha Gupta', username: 'neha.g', role: 'ACCOUNTANT', branch: 'HO', mobile: '9811023417' },
  { staffNo: 'STF-009', name: 'Arvind Tomar', username: 'arvind.t', role: 'RECOVERY_AGENT', branch: 'FS', mobile: '9811023418' },
  { staffNo: 'STF-010', name: 'Pooja Rana', username: 'pooja.r', role: 'DATA_ENTRY', branch: 'HO', mobile: '9811023419' },
  { staffNo: 'STF-011', name: 'Vikram Singh', username: 'vikram.s', role: 'CASHIER', branch: 'BADLI', mobile: '9811023420', counter: 'Counter 3' },
  { staffNo: 'STF-012', name: 'Sunita Bisht', username: 'sunita.b', role: 'LOAN_OFFICER', branch: 'HO', mobile: '9811023421' },
];

export async function seedStaff(db: Db, ref: ReferenceIds, password: string): Promise<Record<string, string>> {
  const passwordHash = await hashPassword(password);
  const ids: Record<string, string> = {};
  for (const s of SEED_STAFF) {
    const [row] = await db
      .insert(staff)
      .values({
        staffNo: s.staffNo,
        username: s.username,
        fullName: s.name,
        mobile: s.mobile,
        email: `${s.username}@jsk.local`,
        roleCode: s.role,
        branchId: ref.branches[s.branch],
        counterLabel: s.counter ?? null,
        nameOnReceipts: s.role === 'SUPER_ADMIN' ? `${s.name.split(' ')[0][0]}. ${s.name.split(' ').at(-1)} (Secretary)` : null,
      })
      .onConflictDoNothing()
      .returning();
    if (row) {
      await db.insert(staffCredentials).values({ staffId: row.id, passwordHash }).onConflictDoNothing();
      ids[s.username] = row.id;
    }
  }
  return ids;
}
