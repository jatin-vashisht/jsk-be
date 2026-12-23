import { addDays, addMonths, ageOn, dateInZone, daysBetween, formatDate, formatDateTime, formatDayLabel, formatTime, isRealDate, monthStart, monthsBack } from './dates';

describe('business dates', () => {
  it('computes the calendar date in Asia/Kolkata, not the server zone', () => {
    // 20:00 UTC on 11 Nov is already 12 Nov 01:30 in India
    expect(dateInZone(new Date('2026-11-11T20:00:00Z'), 'Asia/Kolkata')).toBe('2026-11-12');
    expect(dateInZone(new Date('2026-11-11T18:00:00Z'), 'Asia/Kolkata')).toBe('2026-11-11');
  });

  it('adds days across month and year ends', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('adds months keeping the day (EMI days are 5th/10th/15th)', () => {
    expect(addMonths('2026-01-10', 1)).toBe('2026-02-10');
    expect(addMonths('2026-11-05', 3)).toBe('2027-02-05');
    expect(addMonths('2026-03-15', -3)).toBe('2025-12-15');
  });

  it('clamps to the last day of shorter months', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
  });

  it('finds the first day of the month and earlier months', () => {
    expect(monthStart('2026-11-12')).toBe('2026-11-01');
    expect(monthsBack('2026-11-12', 6)).toBe('2026-05-01');
    expect(monthsBack('2026-02-20', 3)).toBe('2025-11-01');
  });

  it('counts whole days between two dates', () => {
    expect(daysBetween('2026-11-09', '2026-11-12')).toBe(3);
    expect(daysBetween('2026-11-12', '2026-11-12')).toBe(0);
    expect(daysBetween('2026-11-12', '2026-11-09')).toBe(-3);
  });
});

describe('formatDateTime (emails, India time)', () => {
  it('writes the date and 12-hour time in the given zone with upper-case AM/PM', () => {
    expect(formatDateTime(new Date('2026-11-12T06:30:00Z'), 'Asia/Kolkata')).toBe('12 Nov 2026, 12:00 PM');
    expect(formatDateTime(new Date('2026-11-12T19:05:00Z'), 'Asia/Kolkata')).toBe('13 Nov 2026, 12:35 AM');
    expect(formatDateTime(new Date('2026-01-05T03:45:00Z'), 'Asia/Kolkata')).toBe('5 Jan 2026, 9:15 AM');
  });
});

describe('formatDate / isRealDate / ageOn', () => {
  it('writes dates the Indian way', () => {
    expect(formatDate('2026-11-12')).toBe('12 Nov 2026');
    expect(formatDate('2026-01-05')).toBe('5 Jan 2026');
  });
  it('accepts only real calendar dates', () => {
    expect(isRealDate('2024-02-29')).toBe(true);
    expect(isRealDate('2026-02-29')).toBe(false);
    expect(isRealDate('2026-13-01')).toBe(false);
    expect(isRealDate('12/11/2026')).toBe(false);
  });
  it('counts completed years, the birthday itself included', () => {
    expect(ageOn('2008-11-12', '2026-11-12')).toBe(18);
    expect(ageOn('2008-11-13', '2026-11-12')).toBe(17);
    expect(ageOn('2008-12-01', '2026-11-12')).toBe(17);
  });
});

describe('formatDayLabel / formatTime (day book)', () => {
  it('names the weekday and the clock time in India', () => {
    expect(formatDayLabel('2026-11-12')).toBe('Thu, 12 Nov 2026');
    expect(formatDayLabel('2026-11-11')).toBe('Wed, 11 Nov 2026');
    expect(formatDayLabel('2027-01-03')).toBe('Sun, 3 Jan 2027');
    expect(formatTime(new Date('2026-11-12T04:32:00Z'), 'Asia/Kolkata')).toBe('10:02 AM');
    expect(formatTime(new Date('2026-11-12T13:32:00Z'), 'Asia/Kolkata')).toBe('7:02 PM');
  });
});
