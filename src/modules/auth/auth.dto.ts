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

export class ResendOtpDto extends createZodDto(z.object({ challengeId: z.uuid({ error: 'Sign-in attempt is missing or invalid' }) })) {}

export const otpChallengeSchema = z.object({
  challengeId: z.uuid(),
  channel: z.enum(['email', 'sms']),
  destinationMasked: z.string().describe('Where the code was sent, masked (k•••@jsk.local)'),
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
  permissions: z.array(z.string()),
});
export class ProfileDto extends createZodDto(profileSchema) {}
