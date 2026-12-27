import { amortize, emiPaise, partPayment, quote, schedule, topUp, topUpLimit } from './emi';

const rupees = (paise: number) => paise / 100;
/** 1.5 % a month on the reducing balance = 18 % a year (upstream frontend `lib/loan.ts`, Dec 2026). */
const R = 1800;

describe('EMI maths (reducing balance, rounded to the rupee) — must match the frontend lib/loan.ts', () => {
  it('₹2,00,000 for 24 months → EMI ₹9,985; first row ₹6,985 + ₹3,000, balance ₹1,93,015', () => {
    expect(rupees(emiPaise(200_000_00, R, 24))).toBe(9985);
    const [first] = schedule(200_000_00, R, 24, '2027-01-10');
    expect(first).toEqual({ n: 1, dueDate: '2027-01-10', emiPaise: 9_985_00, principalPaise: 6_985_00, interestPaise: 3_000_00, balanceAfterPaise: 193_015_00 });
  });

  it('quote totals come from the schedule (₹2,00,000 × 24 → ₹39,632 interest)', () => {
    const q = quote(200_000_00, R, 24);
    const rows = schedule(200_000_00, R, 24, '2027-01-10');
    expect(rupees(q.emiPaise)).toBe(9985);
    expect(rupees(q.totalInterestPaise)).toBe(39_632);
    expect(q.totalInterestPaise).toBe(rows.reduce((s, r) => s + r.interestPaise, 0));
    expect(q.totalPayablePaise).toBe(rows.reduce((s, r) => s + r.emiPaise, 0));
  });

  it('schedules end at exactly ₹0, principal adds up to the loan, every amount is whole rupees', () => {
    for (const [p, n] of [
      [200_000_00, 24],
      [150_000_00, 36],
      [50_000_00, 12],
      [300_000_00, 48],
      [49_000_00, 24],
    ] as const) {
      const rows = schedule(p, R, n, '2026-01-05');
      expect(rows).toHaveLength(n);
      expect(rows.at(-1)!.balanceAfterPaise).toBe(0);
      expect(rows.reduce((s, r) => s + r.principalPaise, 0)).toBe(p);
      for (const r of rows) {
        expect(r.emiPaise % 100).toBe(0);
        expect(r.emiPaise).toBe(r.principalPaise + r.interestPaise);
      }
    }
  });

  it('LN-2025-0612: ₹1,50,000 × 36 → EMI ₹5,423, ₹89,072 left after 17 EMIs', () => {
    expect(rupees(emiPaise(150_000_00, R, 36))).toBe(5423);
    const rows = schedule(150_000_00, R, 36, '2025-07-10');
    expect(rupees(rows[16].balanceAfterPaise)).toBe(89_072);
  });

  it('schedules one EMI a month from the first due date', () => {
    const rows = schedule(12_000_00, R, 3, '2026-11-15');
    expect(rows.map((r) => r.dueDate)).toEqual(['2026-11-15', '2026-12-15', '2027-01-15']);
    expect(rows.map((r) => r.n)).toEqual([1, 2, 3]);
  });

  it('handles a zero-interest loan', () => {
    expect(emiPaise(12_000_00, 0, 12)).toBe(1_000_00);
  });

  it('amortize without a month count runs until the balance is cleared (the last EMI is smaller)', () => {
    const rows = amortize(69_072_00, R, 5_423_00, '2026-12-10', { startN: 18 });
    expect(rows).toHaveLength(15);
    expect(rows[0].n).toBe(18);
    expect(rows.at(-1)!.balanceAfterPaise).toBe(0);
    expect(rows.at(-1)!.emiPaise).toBeLessThan(5_423_00);
    expect(() => amortize(100_000_00, R, 1_000_00, '2026-12-10')).toThrow(/doesn't cover the interest/);
  });
});

describe('part-payment (LN-2025-0612, ₹20,000 off ₹89,072)', () => {
  const base = { outstandingPaise: 89_072_00, emiPaise: 5_423_00, monthsLeft: 19, amountPaise: 20_000_00, rateBp: R, nextDueDate: '2026-12-10', nextN: 18 };

  it('reduce EMI → ₹4,205 for 19 months, same end date, saves ₹3,133', () => {
    const res = partPayment({ ...base, choice: 'reduce_emi' });
    expect(res.outstandingPaise).toBe(69_072_00);
    expect(res.emiPaise).toBe(4_205_00);
    expect(res.monthsLeft).toBe(19);
    expect(res.endsOn).toBe('2028-06-10');
    expect(res.interestSavedPaise).toBe(3_133_00);
    expect(res.schedule.slice(0, 3).map((r) => [r.n, r.dueDate, r.emiPaise, r.principalPaise, r.interestPaise, r.balanceAfterPaise])).toEqual([
      [18, '2026-12-10', 4_205_00, 3_169_00, 1_036_00, 65_903_00],
      [19, '2027-01-10', 4_205_00, 3_216_00, 989_00, 62_687_00],
      [20, '2027-02-10', 4_205_00, 3_265_00, 940_00, 59_422_00],
    ]);
    expect(res.schedule.at(-1)!.balanceAfterPaise).toBe(0);
  });

  it('reduce tenure → ₹5,423 for 15 months, ends Feb 2028, saves ₹5,795', () => {
    const res = partPayment({ ...base, choice: 'reduce_tenure' });
    expect(res.outstandingPaise).toBe(69_072_00);
    expect(res.emiPaise).toBe(5_423_00);
    expect(res.monthsLeft).toBe(15);
    expect(res.endsOn).toBe('2028-02-10');
    expect(res.interestSavedPaise).toBe(5_795_00);
    expect(res.schedule.at(-1)!.balanceAfterPaise).toBe(0);
  });

  it('paying the whole outstanding clears the schedule; more than that, or nothing, is refused', () => {
    const res = partPayment({ ...base, amountPaise: 89_072_00, choice: 'reduce_emi' });
    expect(res.outstandingPaise).toBe(0);
    expect(res.schedule).toHaveLength(0);
    expect(() => partPayment({ ...base, amountPaise: 89_073_00, choice: 'reduce_emi' })).toThrow(/more than the outstanding/);
    expect(() => partPayment({ ...base, amountPaise: 0, choice: 'reduce_emi' })).toThrow(/Enter the part-payment/);
  });
});

describe('top-up (LN-2025-0612, ₹50,000 over 36 months)', () => {
  it('new principal ₹1,39,072 at EMI ₹5,028; fee ₹500; ₹49,500 paid out; guarantors block ₹10,000 more each', () => {
    const res = topUp({ outstandingPaise: 89_072_00, amountPaise: 50_000_00, months: 36, rateBp: R, firstDueDate: '2026-12-10', nextN: 18, feeBp: 100, feeMinPaise: 250_00 });
    expect(res.principalPaise).toBe(139_072_00);
    expect(res.emiPaise).toBe(5_028_00);
    expect(res.feePaise).toBe(500_00);
    expect(res.payoutPaise).toBe(49_500_00);
    expect(res.blockEachPaise).toBe(10_000_00);
    expect(res.schedule).toHaveLength(36);
    expect(res.schedule[0].n).toBe(18);
    expect(res.schedule[0].interestPaise).toBe(2_086_00);
    expect(res.schedule.at(-1)!.balanceAfterPaise).toBe(0);
  });

  it('top-up limit is ₹1,00,000 and never past the scheme maximum (whole ₹1,000s)', () => {
    expect(topUpLimit(89_072_00, 300_000_00)).toBe(100_000_00);
    expect(topUpLimit(250_000_00, 300_000_00)).toBe(50_000_00);
    expect(topUpLimit(250_500_00, 300_000_00)).toBe(49_000_00);
    expect(topUpLimit(300_000_00, 300_000_00)).toBe(0);
    expect(() => topUp({ outstandingPaise: 1_000_00, amountPaise: 0, months: 12, rateBp: R, firstDueDate: '2027-01-01', nextN: 1, feeBp: 100, feeMinPaise: 250_00 })).toThrow(/Enter the top-up amount/);
  });
});
