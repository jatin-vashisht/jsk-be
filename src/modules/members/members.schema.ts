import { check, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { createdAt, id, isoDate, oneOf, tstz, updatedAt } from '../../db/columns';
import { branches } from '../settings/settings.schema';

/** Members & KYC (backend plan M6, PRD §5.5–5.10). */
export const MEMBER_STATUSES = ['pending_approval', 'active', 'dormant', 'deactivated', 'rejected'] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];
export const KYC_STATUSES = ['pending', 'verified', 'rekyc_due'] as const;
export type KycStatus = (typeof KYC_STATUSES)[number];
export const MEMBERSHIP_TYPES = ['ordinary', 'nominal'] as const;
export const MEMBER_GENDERS = ['female', 'male', 'other'] as const;
export const KYC_METHODS = ['in_person', 'offline_xml', 'secure_qr', 'digilocker'] as const;
export const NOMINEE_RELATIONS = ['spouse', 'son', 'daughter', 'father', 'mother', 'sibling', 'other'] as const;

export const members = pgTable(
  'members',
  {
    id: id(),
    memberNo: text().notNull().unique(), // JSV-M-1249
    fullName: text().notNull(), // as printed on Aadhaar
    fatherSpouseName: text(),
    dateOfBirth: isoDate(),
    gender: text().$type<(typeof MEMBER_GENDERS)[number]>(),
    maritalStatus: text(),
    occupation: text(),
    mobile: text().notNull(),
    email: text(),
    // Address
    addressLine: text(),
    locality: text(),
    city: text(),
    state: text(),
    pinCode: text(),
    // Identity (AES-256-GCM; the keyed hashes find duplicates without decrypting). Nullable only for imported records.
    aadhaarEnc: text(),
    aadhaarLast4: text(),
    aadhaarHash: text().unique(),
    panEnc: text(),
    panLast4: text(),
    panHash: text().unique(),
    // Membership
    membershipType: text().$type<(typeof MEMBERSHIP_TYPES)[number]>().notNull().default('ordinary'),
    sharesApplied: integer().notNull().default(1), // shares asked for at registration (₹ value from Society settings)
    status: text().$type<MemberStatus>().notNull().default('pending_approval'),
    branchId: uuid()
      .notNull()
      .references(() => branches.id),
    joinedOn: isoDate().notNull(), // date the application was registered
    registeredByStaffId: uuid(),
    // KYC check of the original documents
    kycStatus: text().$type<KycStatus>().notNull().default('pending'),
    kycMethod: text().$type<(typeof KYC_METHODS)[number]>(),
    kycVerifiedAt: tstz(),
    kycVerifiedByStaffId: uuid(),
    // Managing committee decision (recorded by staff)
    approvedOn: isoDate(),
    approvedByStaffId: uuid(),
    approvalResolutionNo: text(),
    rejectedOn: isoDate(),
    rejectionReason: text(),
    deactivatedOn: isoDate(),
    feesReceiptNo: text(), // set when the registration fees were collected (opens the CD and share accounts)
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('members_status_chk', oneOf(t.status, MEMBER_STATUSES)),
    check('members_kyc_chk', oneOf(t.kycStatus, KYC_STATUSES)),
    check('members_type_chk', oneOf(t.membershipType, MEMBERSHIP_TYPES)),
    check('members_gender_chk', sql`${t.gender} is null or ${oneOf(t.gender, MEMBER_GENDERS)}`),
    check('members_shares_chk', sql`${t.sharesApplied} >= 0`),
    index('members_branch_idx').on(t.branchId),
    index('members_joined_idx').on(t.joinedOn),
    index('members_mobile_idx').on(t.mobile),
  ],
);

/** Nominee(s). The registration form captures one (share 100%); the table allows more later. */
export const memberNominees = pgTable(
  'member_nominees',
  {
    id: id(),
    memberId: uuid()
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    relation: text().$type<(typeof NOMINEE_RELATIONS)[number]>().notNull(),
    dateOfBirth: isoDate(),
    mobile: text(),
    sharePct: integer().notNull().default(100),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('member_nominees_relation_chk', oneOf(t.relation, NOMINEE_RELATIONS)), index('member_nominees_member_idx').on(t.memberId)],
);

/**
 * Bank account for loan disbursals and deposit payouts. The number is encrypted; a change keeps the
 * old row (valid_to set) so past payouts still show where they went.
 */
export const memberBankAccounts = pgTable(
  'member_bank_accounts',
  {
    id: id(),
    memberId: uuid()
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    bankName: text(),
    branchName: text(),
    ifsc: text().notNull(),
    accountNoEnc: text().notNull(),
    accountLast4: text().notNull(),
    validFrom: tstz().notNull().defaultNow(),
    validTo: tstz(), // null = the account on file
  },
  (t) => [index('member_bank_member_idx').on(t.memberId)],
);

/** Edit history ("recorded in the member's activity log"): one row per changed field, sensitive values masked. */
export const memberChanges = pgTable(
  'member_changes',
  {
    id: id(),
    memberId: uuid()
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    field: text().notNull(),
    oldValue: text(),
    newValue: text(),
    reason: text().notNull(),
    changedByStaffId: uuid().notNull(),
    changedAt: createdAt(),
  },
  (t) => [index('member_changes_member_idx').on(t.memberId, t.changedAt)],
);
