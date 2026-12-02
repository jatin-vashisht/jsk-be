import { addDays, addMonths, dateInZone, daysBetween, monthStart, monthsBack } from './dates';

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
