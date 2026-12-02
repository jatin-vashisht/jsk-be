import { check, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, oneOf, tstz } from '../../db/columns';

/** Sessions and OTP challenges (backend plan §4). Server-side sessions, opaque cookie token. */

export const SUBJECT_TYPES = ['staff', 'member'] as const;
export type SubjectType = (typeof SUBJECT_TYPES)[number];

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    subjectType: text().$type<SubjectType>().notNull(),
    subjectId: uuid().notNull(),
    tokenHash: text().notNull().unique(), // SHA-256 of the cookie token; the token itself is never stored
    ip: text(),
    userAgent: text(),
    createdAt: createdAt(),
    lastSeenAt: tstz().notNull().defaultNow(),
    idleExpiresAt: tstz().notNull(),
    absoluteExpiresAt: tstz().notNull(),
    revokedAt: tstz(),
    revokedReason: text(),
  },
  (t) => [check('sessions_subject_chk', oneOf(t.subjectType, SUBJECT_TYPES)), index('sessions_subject_idx').on(t.subjectType, t.subjectId)],
);

export const OTP_PURPOSES = ['login', 'member_login', 'approval'] as const;
export type OtpPurpose = (typeof OTP_PURPOSES)[number];
export const OTP_CHANNELS = ['email', 'sms'] as const;
export type OtpChannel = (typeof OTP_CHANNELS)[number];

export const otpChallenges = pgTable(
  'otp_challenges',
  {
    id: id(),
    subjectType: text().$type<SubjectType>().notNull(),
    subjectId: uuid().notNull(),
    purpose: text().$type<OtpPurpose>().notNull(),
    channel: text().$type<OtpChannel>().notNull(),
    provider: text().notNull(), // mock | email | (sms provider name later)
    destinationMasked: text().notNull(),
    codeHash: text(), // null when the provider generates and checks the code itself
    providerRef: text(),
    context: jsonb().$type<Record<string, unknown>>(), // approvals: action, record, amount
    expiresAt: tstz().notNull(),
    attempts: integer().notNull().default(0),
    resendCount: integer().notNull().default(0),
    lastSentAt: tstz().notNull().defaultNow(),
    consumedAt: tstz(),
    ip: text(),
    createdAt: createdAt(),
  },
  (t) => [
    check('otp_purpose_chk', oneOf(t.purpose, OTP_PURPOSES)),
    check('otp_channel_chk', oneOf(t.channel, OTP_CHANNELS)),
    index('otp_subject_idx').on(t.subjectType, t.subjectId),
  ],
);
