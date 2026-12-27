import { boolean, check, doublePrecision, index, integer, pgTable, text, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { createdAt, id, isoDate, oneOf, paise, tstz, updatedAt } from '../../db/columns';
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
    memberNo: text().notNull().unique(), // account number: "10" + member number, e.g. 101249
    fullName: text().notNull(), // as printed on Aadhaar
    fatherSpouseName: text(),
    dateOfBirth: isoDate(),
    gender: text().$type<(typeof MEMBER_GENDERS)[number]>(),
    maritalStatus: text(),
    occupation: text(),
    mobile: text().notNull(),
    altMobile: text(),
    email: text(),
    monthlyIncome: text(), // income band, as on the registration form
    employer: text(),
    // Address
    addressLine: text(),
    locality: text(),
    city: text(),
    state: text(),
    pinCode: text(),
    district: text(),
    landmark: text(),
    residenceType: text(),
    // Where the member lives now, when it isn't the permanent address above
    currentAddressLine: text(),
    currentCity: text(),
    currentPinCode: text(),
    // Home GPS point (for recovery visits) or a Google Maps link
    homeLat: doublePrecision(),
    homeLng: doublePrecision(),
    homeAccuracyM: doublePrecision(),
    homeLocatedAt: tstz(),
    homeMapsLink: text(),
    // Identity (AES-256-GCM; the keyed hashes find duplicates without decrypting). Nullable only for imported records.
    aadhaarEnc: text(),
    aadhaarLast4: text(),
    aadhaarHash: text().unique(),
    panEnc: text(),
    panLast4: text(),
    panHash: text().unique(),
    form60: boolean().notNull().default(false), // no PAN: a signed Form 60 instead
    extraIdType: text(), // Voter ID, Driving licence, Passport, Ration card
    extraIdEnc: text(),
    extraIdLast4: text(),
    upiId: text(),
    // Membership
    membershipType: text().$type<(typeof MEMBERSHIP_TYPES)[number]>().notNull().default('ordinary'),
    sharesApplied: integer().notNull().default(0), // no longer used: the society has no share capital (Dec 2026)
    introducerMemberId: uuid().references((): AnyPgColumn => members.id),
    compulsoryMonthlyPaise: paise(), // the compulsory deposit the member pays every month
    // Fees typed at registration (nothing is pre-filled; 0 allowed)
    registrationFeePaise: paise(),
    monthlyDepositPaise: paise(),
    firstCompulsoryDepositPaise: paise(),
    passbookFeePaise: paise(),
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
    // Exit (DEC-24): why, when asked, who closed it, and how the final settlement was paid.
    deactivationReason: text(),
    deactivationNotes: text(),
    deactivationRequestedOn: isoDate(),
    deactivatedByStaffId: uuid(),
    closurePayoutMode: text(), // neft | cash
    closureReference: text(), // the bank transfer's UTR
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
    guardianName: text(), // needed when the nominee is under 18
    position: integer().notNull().default(0), // order on the registration form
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
    accountHolder: text(),
    accountType: text(), // Savings | Current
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
