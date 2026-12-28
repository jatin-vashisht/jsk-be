import { nextRunAt, scheduleLabel } from './schedule-rules';

// Thursday 12 Nov 2026, 4:00 PM India time
const NOW = new Date('2026-11-12T16:00:00+05:30');
const ist = (s: string) => new Date(`${s}+05:30`).toISOString();

describe('scheduled report times (India time)', () => {
  it('daily: later today, otherwise tomorrow', () => {
    expect(nextRunAt({ frequency: 'daily', at: '20:00' }, NOW).toISOString()).toBe(ist('2026-11-12T20:00:00'));
    expect(nextRunAt({ frequency: 'daily', at: '08:00' }, NOW).toISOString()).toBe(ist('2026-11-13T08:00:00'));
    expect(nextRunAt({ frequency: 'daily', at: '16:00' }, NOW).toISOString()).toBe(ist('2026-11-13T16:00:00')); // exactly now: the next one
  });

  it('weekly: the next chosen weekday (1 = Monday … 7 = Sunday)', () => {
    expect(nextRunAt({ frequency: 'weekly', at: '09:00', dayOfWeek: 1 }, NOW).toISOString()).toBe(ist('2026-11-16T09:00:00'));
    expect(nextRunAt({ frequency: 'weekly', at: '18:00', dayOfWeek: 4 }, NOW).toISOString()).toBe(ist('2026-11-12T18:00:00'));
    expect(nextRunAt({ frequency: 'weekly', at: '10:00', dayOfWeek: 4 }, NOW).toISOString()).toBe(ist('2026-11-19T10:00:00'));
    expect(nextRunAt({ frequency: 'weekly', at: '07:00', dayOfWeek: 7 }, NOW).toISOString()).toBe(ist('2026-11-15T07:00:00'));
  });

  it('monthly: the chosen day this month if still ahead, otherwise next month (also across the year end)', () => {
    expect(nextRunAt({ frequency: 'monthly', at: '17:00', dayOfMonth: 12 }, NOW).toISOString()).toBe(ist('2026-11-12T17:00:00'));
    expect(nextRunAt({ frequency: 'monthly', at: '15:00', dayOfMonth: 12 }, NOW).toISOString()).toBe(ist('2026-12-12T15:00:00'));
    expect(nextRunAt({ frequency: 'monthly', at: '07:30', dayOfMonth: 1 }, NOW).toISOString()).toBe(ist('2026-12-01T07:30:00'));
    expect(nextRunAt({ frequency: 'monthly', at: '07:30', dayOfMonth: 1 }, new Date('2026-12-15T10:00:00+05:30')).toISOString()).toBe(ist('2027-01-01T07:30:00'));
  });

  it('says it in words', () => {
    expect(scheduleLabel({ frequency: 'daily', at: '20:00' })).toBe('Every day at 8:00 PM');
    expect(scheduleLabel({ frequency: 'weekly', at: '09:30', dayOfWeek: 1 })).toBe('Every Monday at 9:30 AM');
    expect(scheduleLabel({ frequency: 'monthly', at: '07:00', dayOfMonth: 1 })).toBe('On the 1st of every month at 7:00 AM');
    expect(scheduleLabel({ frequency: 'monthly', at: '12:00', dayOfMonth: 22 })).toBe('On the 22nd of every month at 12:00 PM');
  });
});
