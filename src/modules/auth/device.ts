import Bowser from 'bowser';
import { randomBytes } from 'node:crypto';

/** "Windows · Chrome" from a user agent (sessions list, login activity, new-device alerts). */
export function describeDevice(userAgent: string | null | undefined): { browser: string | null; os: string | null; label: string } {
  const ua = userAgent ? Bowser.parse(userAgent) : null;
  const browser = ua?.browser.name ?? null;
  const os = ua?.os.name ?? null;
  return { browser, os, label: [os, browser].filter(Boolean).join(' · ') || 'Unknown device' };
}

/** The new-device alert email body. */
export function newDeviceAlertText(a: { fullName: string; staffNo: string; device: string; when: string; ip?: string | null }): string {
  return [
    `Hello ${a.fullName},`,
    '',
    `Your JSK account (${a.staffNo}) just signed in from a new device:`,
    `  Device: ${a.device}`,
    `  When: ${a.when} (India time)`,
    ...(a.ip ? [`  IP address: ${a.ip}`] : []),
    '',
    "If this was you, there's nothing to do.",
    "If this wasn't you, ask the super admin to reset your password right away.",
    '',
    'You can turn these alerts off in Settings → Security & login.',
  ].join('\n');
}

/** A random id for the long-lived device cookie (128 bits, URL-safe). */
export function newDeviceId(): string {
  return randomBytes(16).toString('base64url');
}

/** The cookie value if it looks like one we issued, otherwise null (a fresh id is then issued). */
export function validDeviceId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{22,64}$/.test(value) ? value : null;
}
