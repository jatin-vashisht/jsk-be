import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export class StaffLoginDto extends createZodDto(
  z.object({
    login: z.string({ error: 'Enter your staff ID or username' }).trim().min(1, 'Enter your staff ID or username').max(64),
    password: z.string({ error: 'Enter your password' }).min(1, 'Enter your password').max(200),
  }),
) {}

export class VerifyOtpDto extends createZodDto(
  z.object({
    challengeId: z.uuid({ error: 'Sign-in attempt is missing or invalid' }),
    code: z.string({ error: 'Enter the 6-digit code' }).regex(/^\d{6}$/, 'Enter the 6-digit code'),
  }),
) {}

/** Settings → Security → Change password (same rules and messages as the frontend). */
export class ChangePasswordDto extends createZodDto(
  z
    .object({
      current: z.string({ error: 'Enter your current password' }).min(1, 'Enter your current password').max(200),
      next: z
        .string({ error: 'Enter a new password' })
        .min(8, 'At least 8 characters')
        .max(200)
        .regex(/[A-Za-z]/, 'Include a letter')
        .regex(/\d/, 'Include a number'),
      confirm: z.string({ error: 'Type the new password again' }),
    })
    .refine((v) => v.next === v.confirm, { path: ['confirm'], message: "The passwords don't match" })
    .refine((v) => v.next !== v.current, { path: ['next'], message: 'Use a new password' }),
) {}

export class ChangePasswordResultDto extends createZodDto(z.object({ changed: z.literal(true), otherSessionsSignedOut: z.number().int() })) {}

export class ResendOtpDto extends createZodDto(z.object({ challengeId: z.uuid({ error: 'Sign-in attempt is missing or invalid' }) })) {}

export const otpChallengeSchema = z.object({
  challengeId: z.uuid(),
  channel: z.enum(['email', 'sms']),
  channels: z.array(z.enum(['email', 'sms'])).describe('Every channel the code went to: SMS (when on) and email (always, the fallback)'),
  destinations: z.object({ sms: z.string().optional(), email: z.string().optional() }).describe('Masked mobile and email, per channel'),
  destinationMasked: z.string().describe('Where the code went, masked: "+91 98XXX XX672 and k•••@jsk.local"'),
  expiresInSeconds: z.number().int(),
  resendAfterSeconds: z.number().int(),
});
export class OtpChallengeDto extends createZodDto(otpChallengeSchema) {}

export const profileSchema = z.object({
  user: z.object({
    id: z.uuid(),
    staffNo: z.string(),
    username: z.string(),
    fullName: z.string(),
    email: z.string(),
    role: z.object({ code: z.string(), name: z.string() }),
    branch: z.object({ id: z.uuid(), name: z.string() }),
    counterLabel: z.string().nullable(),
    startPage: z.string(),
  }),
  mustChangePassword: z.boolean().describe('True after Add staff / reset: only /auth/me, /auth/logout and /auth/password/change work until it is changed'),
  permissions: z.array(z.string()),
});
export class ProfileDto extends createZodDto(profileSchema) {}
