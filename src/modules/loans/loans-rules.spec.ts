import { allocatePayment, blockPerGuarantor, emiLabel, eligibleUpTo, firstDueDate, loanHealth, nextLoanNo, penalFor, processingFee } from './loans-rules';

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

  it('penal interest: 2% a month on what is overdue, by the day, whole rupees', () => {
    expect(penalFor(9_415_00, 30, 200)).toBe(188_00);
    expect(penalFor(9_415_00, 15, 200)).toBe(94_00);
    expect(penalFor(9_415_00, 0, 200)).toBe(0);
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
    it('oldest first; within an instalment penal, then interest, then principal', () => {
      // EMI 2 is 30 days late on 5 Dec with ₹9,500 unpaid → penal ₹190; ₹500 already paid went to interest.
      const a = allocatePayment(12_000_00, rows, '2026-12-05', 200);
      expect(a.allocations).toEqual([
        { n: 2, penalPaise: 190_00, interestPaise: 1_400_00, principalPaise: 8_100_00, emiPaidPaise: 9_500_00 },
        { n: 3, penalPaise: 0, interestPaise: 1_800_00, principalPaise: 510_00, emiPaidPaise: 2_310_00 },
      ]);
      expect(a.totals).toEqual({ penalPaise: 190_00, interestPaise: 3_200_00, principalPaise: 8_610_00 });
      expect(a.maxPaise).toBe(19_690_00); // everything still owed: 9,500 + 190 penal + 10,000
    });
    it('a payment above everything owed is not allocated', () => {
      expect(allocatePayment(25_000_00, rows, '2026-12-05', 200).leftoverPaise).toBe(5_310_00);
    });
  });
});
