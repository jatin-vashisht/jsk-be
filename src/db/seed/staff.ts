import { eq } from 'drizzle-orm';
import { FieldCipher } from '../../common/crypto';
import { hashPassword } from '../../modules/auth/password';
import type { RoleCode } from '../../modules/access/permissions';
import { staff, staffCredentials } from '../../modules/staff/staff.schema';
import type { Db } from '../db.module';
import { ROLE_DEFAULT_LIMITS, type BranchCode, type ReferenceIds } from './reference';

type SeedStaff = {
  staffNo: string;
  name: string;
  username: string;
  role: RoleCode;
  branch: BranchCode;
  mobile: string;
  counter?: string;
  dob: string;
  joined: string;
  last4: string;
  pan: string;
  address: string;
  reportsTo?: string;
  employment?: 'permanent' | 'contract' | 'probation';
  gender: 'male' | 'female';
  disabled?: string;
};

/** The staff from the frontend mock (jsk-fe/src/lib/mock/staff.ts), as real accounts for testing. */
export const SEED_STAFF: SeedStaff[] = [
  { staffNo: 'STF-001', name: 'Krishna Verma', username: 'krishna.v', role: 'SUPER_ADMIN', branch: 'HO', mobile: '9811230210', dob: '1972-08-15', joined: '2014-04-01', last4: '4471', pan: 'AHKPV2210K', address: 'A-22, Sector 18, Rohini, Delhi – 110089', gender: 'male' },
  { staffNo: 'STF-002', name: 'Priya Sharma', username: 'priya.s', role: 'BRANCH_MANAGER', branch: 'HO', mobile: '9811045672', dob: '1984-03-22', joined: '2016-07-11', last4: '8812', pan: 'BQRPS4410L', address: 'C-7, Shastri Nagar, Badli, Delhi – 110042', reportsTo: 'krishna.v', gender: 'female' },
  { staffNo: 'STF-003', name: 'Ramesh Chauhan', username: 'ramesh.c', role: 'CASHIER', branch: 'BADLI', mobile: '9871203344', dob: '1979-11-02', joined: '2018-02-05', last4: '1290', pan: 'CHRPC7781M', address: 'H.No. 91, Gali No. 3, Siraspur, Delhi – 110042', reportsTo: 'priya.s', gender: 'male', counter: 'Counter 2', disabled: 'On long leave' },
  { staffNo: 'STF-004', name: 'Meena Kumari', username: 'meena.k', role: 'CASHIER', branch: 'HO', mobile: '9871240118', dob: '1990-02-09', joined: '2021-06-14', last4: '6218', pan: 'DKRPK5521M', address: 'B-14, Shastri Nagar, Badli, Delhi – 110042', reportsTo: 'priya.s', gender: 'female', counter: 'Counter 1' },
  { staffNo: 'STF-005', name: 'Rahul Saini', username: 'rahul.s', role: 'CASHIER', branch: 'BADLI', mobile: '9958114420', dob: '1994-06-30', joined: '2022-01-10', last4: '3302', pan: 'EHSPS6620R', address: 'H.No. 12, Libaspur, Delhi – 110042', reportsTo: 'priya.s', gender: 'male', counter: 'Counter 1' },
  { staffNo: 'STF-006', name: 'Manoj Tiwari', username: 'manoj.t', role: 'CASHIER', branch: 'HO', mobile: '9810774512', dob: '1988-12-12', joined: '2020-09-21', last4: '7720', pan: 'FJTPT1192Q', address: 'H.No. 48, Samaypur, Delhi – 110042', reportsTo: 'priya.s', gender: 'male', counter: 'Counter 2' },
  { staffNo: 'STF-007', name: 'Sandeep Rawat', username: 'sandeep.r', role: 'RECOVERY_AGENT', branch: 'FN', mobile: '9717552190', dob: '1986-04-18', joined: '2019-05-02', last4: '5541', pan: 'GKRPR3301A', address: 'H.No. 210, Narela, Delhi – 110040', reportsTo: 'priya.s', gender: 'male' },
  { staffNo: 'STF-008', name: 'Neha Gupta', username: 'neha.g', role: 'ACCOUNTANT', branch: 'HO', mobile: '9899120044', dob: '1987-10-05', joined: '2017-08-28', last4: '9031', pan: 'HLGPG8812B', address: 'D-3, Prashant Vihar, Delhi – 110085', reportsTo: 'krishna.v', gender: 'female' },
  { staffNo: 'STF-009', name: 'Arvind Tomar', username: 'arvind.t', role: 'RECOVERY_AGENT', branch: 'FS', mobile: '9560417733', dob: '1991-01-27', joined: '2023-03-15', last4: '2218', pan: 'JMTPT4471C', address: 'H.No. 6, Siraspur, Delhi – 110042', reportsTo: 'priya.s', gender: 'male' },
  { staffNo: 'STF-010', name: 'Pooja Rana', username: 'pooja.r', role: 'DATA_ENTRY', branch: 'HO', mobile: '9643308821', dob: '1999-07-19', joined: '2026-10-01', last4: '6604', pan: 'KNRPR9902D', address: 'H.No. 77, Badli Village, Delhi – 110042', reportsTo: 'priya.s', gender: 'female', employment: 'probation' },
  { staffNo: 'STF-011', name: 'Vikram Singh', username: 'vikram.s', role: 'CASHIER', branch: 'BADLI', mobile: '9810063391', dob: '1989-09-09', joined: '2020-02-17', last4: '8843', pan: 'LPSPS2219E', address: 'H.No. 33, Libaspur, Delhi – 110042', reportsTo: 'priya.s', gender: 'male', counter: 'Counter 3' },
  { staffNo: 'STF-012', name: 'Sunita Bisht', username: 'sunita.b', role: 'LOAN_OFFICER', branch: 'HO', mobile: '9958220187', dob: '1993-05-14', joined: '2024-07-01', last4: '1176', pan: 'MQBPB6631F', address: 'H.No. 5, Shahbad Daulatpur, Delhi – 110042', reportsTo: 'priya.s', gender: 'female' },
];

/**
 * Seeded accounts have no login-hours restriction, so developers can sign in at any time.
 * Only the last 4 Aadhaar digits are seeded (no full numbers in demo data).
 */
export async function seedStaff(db: Db, ref: ReferenceIds, password: string, fieldKey: string): Promise<Record<string, string>> {
  const cipher = new FieldCipher(fieldKey);
  const passwordHash = await hashPassword(password);
  const ids: Record<string, string> = {};
  for (const s of SEED_STAFF) {
    const limits = ROLE_DEFAULT_LIMITS[s.role];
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
        status: s.disabled ? 'disabled' : 'active',
        disabledAt: s.disabled ? new Date() : null,
        disabledReason: s.disabled ?? null,
        counterLabel: s.counter ?? null,
        nameOnReceipts: s.role === 'SUPER_ADMIN' ? `${s.name[0]}. ${s.name.split(' ').at(-1)} (Secretary)` : null,
        dateOfBirth: s.dob,
        gender: s.gender,
        aadhaarLast4: s.last4,
        panEnc: cipher.encrypt(s.pan),
        address: s.address,
        reportsToStaffId: s.reportsTo ? ids[s.reportsTo] : null,
        joiningDate: s.joined,
        employmentType: s.employment ?? 'permanent',
        suggestedLimitPaise: limits.daily,
        maxSinglePaise: limits.maxSingle,
        limitCounts: s.role === 'DATA_ENTRY' || s.role === 'SUPER_ADMIN' ? null : { deposits: true, withdrawals: true, emis: true, fees: true, transfers: false },
      })
      .onConflictDoNothing()
      .returning();
    if (row) {
      await db.insert(staffCredentials).values({ staffId: row.id, passwordHash }).onConflictDoNothing();
      ids[s.username] = row.id;
    } else {
      const [existing] = await db.select({ id: staff.id }).from(staff).where(eq(staff.username, s.username));
      if (existing) ids[s.username] = existing.id;
    }
  }
  return ids;
}
