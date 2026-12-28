/** When a scheduled report runs next, in India time (UTC+5:30, no daylight saving). Pure, unit-tested. */

export type ScheduleTiming = { frequency: 'daily' | 'weekly' | 'monthly'; at: string; dayOfWeek?: number | null; dayOfMonth?: number | null };

const IST_MS = 330 * 60_000;
const DAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** The UTC instant of `yyyy-mm-dd` at `HH:MM` India time. */
function istInstant(y: number, m: number, d: number, at: string): Date {
  const [hh, mm] = at.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - IST_MS);
}

/** The first run strictly after `after`. */
export function nextRunAt(s: ScheduleTiming, after: Date): Date {
  const local = new Date(after.getTime() + IST_MS); // India wall-clock, read with getUTC*
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth() + 1;
  const d = local.getUTCDate();
  if (s.frequency === 'monthly') {
    const day = s.dayOfMonth ?? 1;
    const thisMonth = istInstant(y, m, day, s.at);
    if (thisMonth > after) return thisMonth;
    return m === 12 ? istInstant(y + 1, 1, day, s.at) : istInstant(y, m + 1, day, s.at);
  }
  for (let k = 0; k <= 7; k++) {
    const day = new Date(Date.UTC(y, m - 1, d + k));
    const weekday = ((day.getUTCDay() + 6) % 7) + 1; // 1 = Monday … 7 = Sunday
    if (s.frequency === 'weekly' && weekday !== (s.dayOfWeek ?? 1)) continue;
    const at = istInstant(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), s.at);
    if (at > after) return at;
  }
  throw new Error('no next run found');
}

const time12 = (at: string) => {
  const [h, m] = at.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

/** "Every day at 8:00 PM", "Every Monday at 9:30 AM", "On the 1st of every month at 7:00 AM". */
export function scheduleLabel(s: ScheduleTiming): string {
  if (s.frequency === 'daily') return `Every day at ${time12(s.at)}`;
  if (s.frequency === 'weekly') return `Every ${DAYS[s.dayOfWeek ?? 1]} at ${time12(s.at)}`;
  return `On the ${ordinal(s.dayOfMonth ?? 1)} of every month at ${time12(s.at)}`;
}
