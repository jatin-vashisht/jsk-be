import { check, index, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, isoDate, oneOf, updatedAt } from '../../db/columns';
import { branches } from '../settings/settings.schema';

/**
 * Members (backend plan M6). Only the columns the dashboard needs exist so far; KYC, nominees,
 * bank accounts, documents and encrypted Aadhaar/PAN are added by the Members module migration.
 */
export const MEMBER_STATUSES = ['pending_approval', 'active', 'dormant', 'deactivated', 'rejected'] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];
export const KYC_STATUSES = ['pending', 'verified', 'rekyc_due'] as const;
export const MEMBERSHIP_TYPES = ['ordinary', 'nominal'] as const;

export const members = pgTable(
  'members',
  {
    id: id(),
    memberNo: text().notNull().unique(), // JSV-M-1249
    fullName: text().notNull(),
    fatherSpouseName: text(),
    mobile: text().notNull(),
    email: text(),
    membershipType: text().$type<(typeof MEMBERSHIP_TYPES)[number]>().notNull().default('ordinary'),
    status: text().$type<MemberStatus>().notNull().default('pending_approval'),
    kycStatus: text().$type<(typeof KYC_STATUSES)[number]>().notNull().default('pending'),
    branchId: uuid()
      .notNull()
      .references(() => branches.id),
    joinedOn: isoDate().notNull(), // date the application was registered
    approvedOn: isoDate(),
    deactivatedOn: isoDate(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('members_status_chk', oneOf(t.status, MEMBER_STATUSES)),
    check('members_kyc_chk', oneOf(t.kycStatus, KYC_STATUSES)),
    check('members_type_chk', oneOf(t.membershipType, MEMBERSHIP_TYPES)),
    index('members_branch_idx').on(t.branchId),
    index('members_joined_idx').on(t.joinedOn),
  ],
);
