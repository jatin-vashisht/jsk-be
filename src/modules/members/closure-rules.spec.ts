import { accruedInterestPaise, closureLine, fdPrematureInterestPaise } from './closure-rules';

describe('closing interest (member deactivation)', () => {
  it('a steady balance earns the yearly rate over a year', () => {
    // ₹10,000 at 4% for 365 days = ₹400
    expect(accruedInterestPaise({ rateBp: 400, from: '2026-04-01', to: '2027-04-01', closingPaise: 10_000_00, movements: [] })).toBe(400_00);
  });

  it('daily balances: a deposit half-way earns only from its date', () => {
    // ₹10,000 for 183 days + ₹20,000 for 182 days at 4% = ₹599.45
    const movements = [{ date: '2026-10-01', signedPaise: 10_000_00 }];
    expect(accruedInterestPaise({ rateBp: 400, from: '2026-04-01', to: '2027-04-01', closingPaise: 20_000_00, movements })).toBe(599_45);
  });

  it('a withdrawal lowers the balance from its date; movements outside the period are ignored', () => {
    const movements = [
      { date: '2026-03-15', signedPaise: 99_999_00 }, // before the period: already in the opening balance
      { date: '2026-10-01', signedPaise: -5_000_00 },
    ];
    // ₹10,000 for 183 days + ₹5,000 for 182 days at 4% = ₹200.55 + ₹99.73 = ₹300.27
    expect(accruedInterestPaise({ rateBp: 400, from: '2026-04-01', to: '2027-04-01', closingPaise: 5_000_00, movements })).toBe(300_27);
  });

  it('nothing for no days, a zero rate or an empty account', () => {
    expect(accruedInterestPaise({ rateBp: 400, from: '2027-04-01', to: '2027-04-01', closingPaise: 10_000_00, movements: [] })).toBe(0);
    expect(accruedInterestPaise({ rateBp: 0, from: '2026-04-01', to: '2027-04-01', closingPaise: 10_000_00, movements: [] })).toBe(0);
    expect(accruedInterestPaise({ rateBp: 400, from: '2026-04-01', to: '2027-04-01', closingPaise: 0, movements: [] })).toBe(0);
  });

  it('a fixed deposit closed early earns 1% less, simple interest from the day it opened', () => {
    // ₹1,00,000 at 7.5% − 1% = 6.5% for a year = ₹6,500
    expect(fdPrematureInterestPaise({ principalPaise: 1_00_000_00, rateBp: 750, from: '2026-04-01', to: '2027-04-01' })).toBe(6_500_00);
    // A rate at or below the penalty earns nothing (never negative)
    expect(fdPrematureInterestPaise({ principalPaise: 1_00_000_00, rateBp: 80, from: '2026-04-01', to: '2027-04-01' })).toBe(0);
  });

  it('a closing line: balance + interest is what the member gets; old share accounts get no interest', () => {
    expect(closureLine({ accountNo: 'SB-1004', product: 'SB', balancePaise: 20_000_00, interestPaise: 599_45 })).toEqual({ accountNo: 'SB-1004', product: 'SB', balancePaise: 20_000_00, interestPaise: 599_45, payoutPaise: 20_599_45 });
    expect(closureLine({ accountNo: 'SH-1004', product: 'SHARE', balancePaise: 1_000_00, interestPaise: 50_00 })).toMatchObject({ interestPaise: 0, payoutPaise: 1_000_00 });
  });
});
