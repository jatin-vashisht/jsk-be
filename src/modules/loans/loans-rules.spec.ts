import { allocatePayment, blockPerGuarantor, emiLabel, eligibleUpTo, firstDueDate, lateFeeFor, loanHealth, nextLoanNo, processingFee } from './loans-rules';

describe('loan rules', () => {
  it('labels the instalments a payment covered, with consecutive ones as ranges', () => {
    expect(emiLabel([3])).toBe('EMI 3');
    expect(emiLabel([3, 4])).toBe('EMI 3–4');
    expect(emiLabel([1, 3, 4, 5, 9])).toBe('EMI 1, 3–5, 9');
  });

  it('eligibility: 3.5 × deposits, in steps of ₹10,000, never above the scheme maximum', () => {
    expect(eligibleUpTo(70_000_00, 3_00_000_00)).toBe(2_40_000_00); // 2,45,000 → 2,40,000
    expect(eligibleUpTo(1_00_000_00, 3_00_000_00)).toBe(3_00_000_00);
    expect(eligibleUpTo(0, 3_00_000_00)).toBe(0);
  });

  it('processing fee 1% (minimum ₹250, whole rupees); 20% of the loan blocked per guarantor', () => {
    expect(processingFee(2_00_000_00, 100, 250_00)).toBe(2_000_00);
    expect(processingFee(10_000_00, 100, 250_00)).toBe(250_00);
    expect(processingFee(1_23_456_00, 100, 250_00)).toBe(1_235_00);
    expect(blockPerGuarantor(2_00_000_00)).toBe(40_000_00);
    expect(blockPerGuarantor(1_23_455_00)).toBe(24_691_00);
  });

  it('the first EMI falls on the chosen day of the month after the issue', () => {
    expect(firstDueDate('2026-11-12', 5)).toBe('2026-12-05');
    expect(firstDueDate('2026-12-30', 15)).toBe('2027-01-15');
  });

  it('health: regular, due this week, overdue 1–30 days, NPA after 30', () => {
    expect(loanHealth(null, '2026-11-20', '2026-11-12')).toEqual({ status: 'regular', daysOverdue: 0 });
    expect(loanHealth(null, '2026-11-15', '2026-11-12')).toEqual({ status: 'due_soon', daysOverdue: 0 });
    expect(loanHealth('2026-11-12', '2026-11-12', '2026-11-12')).toEqual({ status: 'due_soon', daysOverdue: 0 }); // due today
    expect(loanHealth('2026-11-02', '2026-11-02', '2026-11-12')).toEqual({ status: 'overdue', daysOverdue: 10 });
    expect(loanHealth('2026-10-13', '2026-10-13', '2026-11-12')).toEqual({ status: 'overdue', daysOverdue: 30 });
    expect(loanHealth('2026-10-12', '2026-10-12', '2026-11-12')).toEqual({ status: 'npa', daysOverdue: 31 });
    expect(loanHealth(null, null, '2026-11-12')).toEqual({ status: 'regular', daysOverdue: 0 });
  });

  it('late fee: nothing up to 15 days late; from the 16th day 0.25% of the whole EMI, once, whole rupees', () => {
    const policy = { lateFeeBp: 25, lateFeeGraceDays: 15 };
    expect(lateFeeFor(5_423_00, 0, policy)).toBe(0);
    expect(lateFeeFor(5_423_00, 8, policy)).toBe(0);
    expect(lateFeeFor(5_423_00, 15, policy)).toBe(0);
    expect(lateFeeFor(5_423_00, 16, policy)).toBe(14_00);
    expect(lateFeeFor(5_423_00, 90, policy)).toBe(14_00); // the same fee however late
    expect(lateFeeFor(9_985_00, 20, policy)).toBe(25_00);
  });

  it('loan numbers run on per year', () => {
    expect(nextLoanNo(2026, null)).toBe('LN-2026-0001');
    expect(nextLoanNo(2026, 148)).toBe('LN-2026-0149');
  });

  describe('allocating a payment', () => {
    const rows = [
      { n: 1, dueDate: '2026-10-05', emiPaise: 10_000_00, principalPaise: 8_000_00, interestPaise: 2_000_00, paidPaise: 10_000_00 },
      { n: 2, dueDate: '2026-11-05', emiPaise: 10_000_00, principalPaise: 8_100_00, interestPaise: 1_900_00, paidPaise: 500_00 },
      { n: 3, dueDate: '2026-12-05', emiPaise: 10_000_00, principalPaise: 8_200_00, interestPaise: 1_800_00, paidPaise: 0 },
    ];
    const policy = { lateFeeBp: 25, lateFeeGraceDays: 15 };
    it('oldest first; within an instalment the late fee, then interest, then principal', () => {
      // EMI 2 is 30 days late on 5 Dec → late fee 0.25% of ₹10,000 = ₹25; the ₹500 already paid went to interest.
      const a = allocatePayment(12_000_00, rows, '2026-12-05', policy);
      expect(a.allocations).toEqual([
        { n: 2, lateFeePaise: 25_00, interestPaise: 1_400_00, principalPaise: 8_100_00, emiPaidPaise: 9_500_00 },
        { n: 3, lateFeePaise: 0, interestPaise: 1_800_00, principalPaise: 675_00, emiPaidPaise: 2_475_00 },
      ]);
      expect(a.totals).toEqual({ lateFeePaise: 25_00, interestPaise: 3_200_00, principalPaise: 8_775_00 });
      expect(a.maxPaise).toBe(19_525_00); // everything still owed: 9,500 + ₹25 late fee + 10,000
    });
    it('within the 15-day grace window there is no late fee', () => {
      const a = allocatePayment(9_500_00, rows, '2026-11-20', policy);
      expect(a.totals.lateFeePaise).toBe(0);
    });
    it('the late fee is charged once: what an earlier payment already paid towards it is not charged again', () => {
      const paidFee = rows.map((r) => (r.n === 2 ? { ...r, lateFeePaidPaise: 25_00 } : r));
      const a = allocatePayment(9_500_00, paidFee, '2026-12-05', policy);
      expect(a.allocations[0]).toEqual({ n: 2, lateFeePaise: 0, interestPaise: 1_400_00, principalPaise: 8_100_00, emiPaidPaise: 9_500_00 });
    });
    it('a payment above everything owed is not allocated', () => {
      expect(allocatePayment(25_000_00, rows, '2026-12-05', policy).leftoverPaise).toBe(5_475_00);
    });
  });
});
