import { randomInt } from 'node:crypto';
import type { IsoDate } from '../../common/dates';

/** Pure rules for staff accounts (PRD §2.4, §5.30). */

// No 0/O/1/l/I so a password read out over the counter can't be misheard.
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';

/** 10 characters with at least 3 letters and 3 digits, e.g. "q7Hx4Ma9Kp". */
export function temporaryPassword(): string {
  const chars = [
    ...Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]),
    ...Array.from({ length: 3 }, () => DIGITS[randomInt(DIGITS.length)]),
    ...Array.from({ length: 2 }, () => (LETTERS + DIGITS)[randomInt(LETTERS.length + DIGITS.length)]),
  ];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

/** Allowed sign-in windows offered on the Add staff form. Days: 0 = Sunday … 6 = Saturday. */
export const LOGIN_HOURS = {
  tue_sun_10_19: { label: '10:00 AM – 7:00 PM · Tue–Sun', days: [0, 2, 3, 4, 5, 6], from: 10 * 60, to: 19 * 60 },
  mon_sat_9_18: { label: '9:00 AM – 6:00 PM · Mon–Sat', days: [1, 2, 3, 4, 5, 6], from: 9 * 60, to: 18 * 60 },
  all_days_8_20: { label: '8:00 AM – 8:00 PM · all days (field staff)', days: [0, 1, 2, 3, 4, 5, 6], from: 8 * 60, to: 20 * 60 },
} as const;
export type LoginHoursPreset = keyof typeof LOGIN_HOURS;
export const LOGIN_HOURS_PRESETS = Object.keys(LOGIN_HOURS) as [LoginHoursPreset, ...LoginHoursPreset[]];

export function loginHoursLabel(preset: LoginHoursPreset): string {
  return LOGIN_HOURS[preset].label;
}

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** True when `instant` falls inside the preset's days and hours in `timeZone`. Null = no limit. */
export function withinLoginHours(preset: LoginHoursPreset | null | undefined, instant: Date, timeZone: string): boolean {
  if (!preset) return true;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  const rule = LOGIN_HOURS[preset];
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return (rule.days as readonly number[]).includes(WEEKDAY[parts.weekday]) && minutes >= rule.from && minutes < rule.to;
}

/** Completed years of age on `on`. */
export function ageOn(dateOfBirth: IsoDate, on: IsoDate): number {
  const [y1, m1, d1] = dateOfBirth.split('-').map(Number);
  const [y2, m2, d2] = on.split('-').map(Number);
  return y2 - y1 - (m2 < m1 || (m2 === m1 && d2 < d1) ? 1 : 0);
}

export function maskAadhaar(last4: string | null): string | null {
  return last4 ? `XXXX XXXX ${last4}` : null;
}

export function nextStaffNo(existing: string[]): string {
  const max = existing.reduce((m, s) => Math.max(m, Number(s.replace(/\D/g, '')) || 0), 0);
  return `STF-${String(max + 1).padStart(3, '0')}`;
}


/** My profile → "Start page after login". A page is offered only if the person can open it. */
export const START_PAGES = [
  { value: 'dashboard', label: 'Dashboard', needsAny: [] as string[] },
  { value: 'members', label: 'Members', needsAny: ['members.view'] },
  { value: 'loans', label: 'Loans', needsAny: ['loans.view'] },
  { value: 'transactions', label: 'Transactions', needsAny: ['cash.post', 'reports.view'] },
] as const;
export type StartPage = (typeof START_PAGES)[number]['value'];
export const START_PAGE_VALUES = START_PAGES.map((p) => p.value) as [StartPage, ...StartPage[]];

export function startPagesFor(permissions: Set<string>): { value: StartPage; label: string }[] {
  return START_PAGES.filter((p) => p.needsAny.length === 0 || p.needsAny.some((k) => permissions.has(k))).map(({ value, label }) => ({ value, label }));
}
