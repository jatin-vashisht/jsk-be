import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { MOBILE } from '../../common/patterns';
import { NOTIFICATION_EVENT_CODES } from './notification-events';
import { START_PAGE_VALUES } from './staff-rules';

/** Settings → Your account (PRD §5.33 a–c). Messages match the frontend's settings schemas. */

const EMAIL_REQUIRED = 'Enter your email (sign-in codes are sent here)';

export const updateMyProfileSchema = z
  .object({
    fullName: z.string({ error: 'Enter your full name' }).trim().min(3, 'Enter your full name').max(100, 'Keep it under 100 characters'),
    nameOnReceipts: z
      .string()
      .trim()
      .max(40, 'Keep it under 40 characters')
      .nullable()
      .transform((v) => v || null)
      .describe('Printed on receipts, e.g. "K. Verma (Secretary)"; empty = full name'),
    mobile: z.string({ error: 'Enter a 10-digit mobile starting with 6–9' }).regex(MOBILE, 'Enter a 10-digit mobile starting with 6–9'),
    email: z.string({ error: EMAIL_REQUIRED }).trim().toLowerCase().min(1, EMAIL_REQUIRED).pipe(z.email('Enter a valid email')).describe('Sign-in and approval codes are sent here'),
    language: z.enum(['en', 'hi'], { error: 'Pick a language' }).refine((v) => v === 'en', 'Hindi is coming soon'),
    startPage: z.enum(START_PAGE_VALUES, { error: 'Pick a start page' }),
  })
  .partial()
  .describe('Role and branch are changed by the super admin on the staff profile, not here');
export class UpdateMyProfileDto extends createZodDto(updateMyProfileSchema) {}
export type UpdateMyProfileInput = z.infer<typeof updateMyProfileSchema>;

const option = z.object({ value: z.string(), label: z.string() });
export class MyProfileDto extends createZodDto(
  z.object({
    staffNo: z.string(),
    username: z.string(),
    fullName: z.string(),
    nameOnReceipts: z.string().nullable(),
    mobile: z.string(),
    email: z.string(),
    role: z.object({ code: z.string(), name: z.string() }),
    branch: z.object({ id: z.uuid(), name: z.string() }),
    joiningDate: z.string().nullable(),
    language: z.string(),
    startPage: z.string(),
    photoUrl: z.string().nullable().describe('Your profile photo (upload: POST /files {purpose: profile_photo, owner: me}; remove: DELETE /files/:id)'),
    options: z.object({ language: z.array(option.extend({ available: z.boolean() })), startPage: z.array(option) }),
  }),
) {}

export const updateMySecuritySchema = z
  .object({
    signInAlerts: z.boolean().describe('Email me when my account signs in from a new device'),
    twoStepLogin: z.boolean().describe('Always on; false is refused'),
  })
  .partial();
export class UpdateMySecurityDto extends createZodDto(updateMySecuritySchema) {}

export class MySecurityDto extends createZodDto(
  z.object({
    password: z.object({ changedAt: z.string(), daysSinceChange: z.number().int(), changeEveryDays: z.number().int(), temporary: z.boolean() }),
    twoStepLogin: z.object({ enabled: z.literal(true), required: z.literal(true), channel: z.literal('email'), sentTo: z.string() }),
    signInAlerts: z.object({ enabled: z.boolean(), channel: z.literal('email') }),
    topUpOtp: z.boolean().nullable().describe('"Confirm top-ups with OTP" (a Daily limit rule); null if you don\'t top up limits'),
  }),
) {}

const sessionSchema = z.object({
  id: z.uuid(),
  current: z.boolean().describe('This device'),
  device: z.object({ browser: z.string().nullable(), os: z.string().nullable(), label: z.string() }),
  ip: z.string().nullable(),
  startedAt: z.string(),
  lastSeenAt: z.string(),
});
export class MySessionsDto extends createZodDto(z.object({ sessions: z.array(sessionSchema) })) {}
export class SignedOutOthersDto extends createZodDto(z.object({ signedOut: z.number().int() })) {}

const choice = { inApp: z.boolean(), sms: z.boolean(), email: z.boolean() };
export const updatePreferencesSchema = z.object({
  events: z
    .array(
      z.object({
        code: z.string().refine((c) => NOTIFICATION_EVENT_CODES.includes(c), 'Unknown event'),
        ...choice,
        sms: z.boolean().refine((v) => !v, "SMS to staff isn't set up yet — use email"),
      }),
    )
    .superRefine((items, ctx) => {
      const seen = new Set<string>();
      items.forEach((e, i) => {
        if (seen.has(e.code)) ctx.addIssue({ code: 'custom', path: [i, 'code'], message: 'This event is listed twice' });
        seen.add(e.code);
      });
    }),
});
export class UpdatePreferencesDto extends createZodDto(updatePreferencesSchema) {}

export class PreferencesDto extends createZodDto(
  z.object({
    channels: z.array(z.object({ code: z.string(), label: z.string(), available: z.boolean() })),
    events: z.array(z.object({ code: z.string(), label: z.string(), ...choice })),
  }),
) {}
