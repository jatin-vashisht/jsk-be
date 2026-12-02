import { emiPaise, quote, schedule } from './emi';

const rupees = (paise: number) => paise / 100;

describe('EMI maths (reducing balance, rounded to the rupee) — must match the frontend', () => {
  it('LN-2025-0612: ₹1,50,000 at 12% for 36 months → EMI ₹4,982', () => {
    expect(rupees(emiPaise(150_000_00, 1200, 36))).toBe(4982);
  });

  it('LN-2026-0148: ₹2,00,000 at 12% for 24 months → EMI ₹9,415, quoted interest ₹25,960', () => {
    const q = quote(200_000_00, 1200, 24);
    expect(rupees(q.emiPaise)).toBe(9415);
    expect(rupees(q.totalInterestPaise)).toBe(25_960); // EMI × n − P, as the application screen shows
    expect(rupees(q.totalPayablePaise)).toBe(225_960);
  });

  it('schedule interest is what is actually charged (last EMI absorbs rounding, so ≤ the quote)', () => {
    const rows = schedule(200_000_00, 1200, 24, '2026-12-05');
    const interest = rows.reduce((n, r) => n + r.interestPaise, 0);
    const paid = rows.reduce((n, r) => n + r.emiPaise, 0);
    expect(paid - 200_000_00).toBe(interest);
    expect(interest).toBeLessThanOrEqual(quote(200_000_00, 1200, 24).totalInterestPaise);
  });

  it('LN-2025-0612: after 17 EMIs ₹85,825 is outstanding', () => {
    const rows = schedule(150_000_00, 1200, 36, '2025-06-05');
    expect(rupees(rows[16].balanceAfterPaise)).toBe(85_825);
  });

  it('ends at exactly zero, principal parts sum to the loan, every amount is whole rupees', () => {
    const rows = schedule(49_000_00, 1200, 24, '2026-12-10');
    expect(rows).toHaveLength(24);
    expect(rows.at(-1)!.balanceAfterPaise).toBe(0);
    expect(rows.reduce((n, r) => n + r.principalPaise, 0)).toBe(49_000_00);
    for (const r of rows) {
      expect(r.emiPaise % 100).toBe(0);
      expect(r.emiPaise).toBe(r.principalPaise + r.interestPaise);
    }
  });

  it('schedules one EMI a month from the first due date', () => {
    const rows = schedule(12_000_00, 1200, 3, '2026-11-15');
    expect(rows.map((r) => r.dueDate)).toEqual(['2026-11-15', '2026-12-15', '2027-01-15']);
    expect(rows.map((r) => r.n)).toEqual([1, 2, 3]);
  });

  it('handles a zero-interest loan', () => {
    expect(emiPaise(12_000_00, 0, 12)).toBe(1_000_00);
  });
});
