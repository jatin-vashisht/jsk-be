import { fiscalYear, journalLegs, receiptNo, type Leg } from './ledger-rules';

const sum = (legs: Leg[], k: 'debitPaise' | 'creditPaise') => legs.reduce((s, l) => s + l[k], 0);
const SB = { id: 'sb-1', product: 'SB' as const };

describe('journalLegs (double entry)', () => {
  it('a cash deposit: cash in hand up, member savings up', () => {
    expect(journalLegs({ type: 'deposit', mode: 'cash', amountPaise: 5_000_00, account: SB })).toEqual([
      { gl: 'CASH', debitPaise: 5_000_00, creditPaise: 0 },
      { gl: 'SB', accountId: 'sb-1', debitPaise: 0, creditPaise: 5_000_00 },
    ]);
  });

  it('UPI, cheque and NEFT go through the bank; an auto-debit or transfer from savings debits that account', () => {
    expect(journalLegs({ type: 'deposit', mode: 'upi', amountPaise: 100, account: SB })[0]).toEqual({ gl: 'BANK', debitPaise: 100, creditPaise: 0 });
    expect(journalLegs({ type: 'deposit', mode: 'auto_debit', amountPaise: 500_00, account: { id: 'cd-1', product: 'CD' }, sourceAccountId: 'sb-1' })).toEqual([
      { gl: 'SB', accountId: 'sb-1', debitPaise: 500_00, creditPaise: 0 },
      { gl: 'CD', accountId: 'cd-1', debitPaise: 0, creditPaise: 500_00 },
    ]);
    // A transfer without a source account came from the member's own bank.
    expect(journalLegs({ type: 'deposit', mode: 'transfer', amountPaise: 100, account: SB })[0].gl).toBe('BANK');
  });

  it('withdrawals and closure payouts reduce the member account', () => {
    expect(journalLegs({ type: 'withdrawal', mode: 'cash', amountPaise: 2_000_00, account: SB })).toEqual([
      { gl: 'SB', accountId: 'sb-1', debitPaise: 2_000_00, creditPaise: 0 },
      { gl: 'CASH', debitPaise: 0, creditPaise: 2_000_00 },
    ]);
    expect(journalLegs({ type: 'closure_payout', mode: 'neft', amountPaise: 100, account: { id: 'cd-1', product: 'CD' } })[1].gl).toBe('BANK');
  });

  it('share capital, fees and deposit interest', () => {
    expect(journalLegs({ type: 'share', mode: 'cash', amountPaise: 200_00, account: { id: 'sh-1', product: 'SHARE' } })[1]).toEqual({ gl: 'SHARE', accountId: 'sh-1', debitPaise: 0, creditPaise: 200_00 });
    expect(journalLegs({ type: 'fee', mode: 'cash', amountPaise: 100_00 })[1]).toEqual({ gl: 'FEE_INCOME', debitPaise: 0, creditPaise: 100_00 });
    expect(journalLegs({ type: 'interest', mode: 'system', amountPaise: 450_00, account: SB })).toEqual([
      { gl: 'INT_EXPENSE', debitPaise: 450_00, creditPaise: 0 },
      { gl: 'SB', accountId: 'sb-1', debitPaise: 0, creditPaise: 450_00 },
    ]);
  });

  it('loans: disbursal debits the loan; an EMI splits into principal, interest and late fee', () => {
    expect(journalLegs({ type: 'disbursal', mode: 'neft', amountPaise: 50_000_00, loanId: 'ln-1' })[0]).toEqual({ gl: 'LOANS', loanId: 'ln-1', debitPaise: 50_000_00, creditPaise: 0 });
    const emi = journalLegs({ type: 'emi', mode: 'cash', amountPaise: 5_649_00, loanId: 'ln-1', allocation: { principalPaise: 4_649_00, interestPaise: 950_00, lateFeePaise: 50_00 } });
    expect(emi.map((l) => [l.gl, l.debitPaise, l.creditPaise])).toEqual([
      ['CASH', 5_649_00, 0],
      ['LOANS', 0, 4_649_00],
      ['INT_INCOME', 0, 950_00],
      ['LATE_FEE_INCOME', 0, 50_00],
    ]);
    expect(journalLegs({ type: 'emi', mode: 'upi', amountPaise: 100, loanId: 'ln-1' }).map((l) => l.gl)).toEqual(['BANK', 'LOANS']);
    expect(journalLegs({ type: 'emi', mode: 'cash', amountPaise: 100, loanId: 'ln-1', allocation: { principalPaise: 0, interestPaise: 100 } }).map((l) => l.gl)).toEqual(['CASH', 'INT_INCOME']);
  });

  it('every booking balances', () => {
    const cases = [
      journalLegs({ type: 'deposit', mode: 'cheque', amountPaise: 12_345, account: SB }),
      journalLegs({ type: 'transfer', mode: 'transfer', amountPaise: 1_000_00, account: { id: 'rd-1', product: 'RD' }, sourceAccountId: 'sb-1' }),
      journalLegs({ type: 'emi', mode: 'cash', amountPaise: 3_000_00, loanId: 'l', allocation: { principalPaise: 2_500_00, interestPaise: 500_00 } }),
    ];
    for (const legs of cases) expect(sum(legs, 'debitPaise')).toBe(sum(legs, 'creditPaise'));
  });

  it('refuses what it cannot book', () => {
    expect(() => journalLegs({ type: 'deposit', mode: 'cash', amountPaise: 0, account: SB })).toThrow(/positive/);
    expect(() => journalLegs({ type: 'deposit', mode: 'cash', amountPaise: 10.5, account: SB })).toThrow(/positive/);
    expect(() => journalLegs({ type: 'deposit', mode: 'cash', amountPaise: 100 })).toThrow(/needs an account/);
    expect(() => journalLegs({ type: 'disbursal', mode: 'cash', amountPaise: 100 })).toThrow(/needs a loan/);
    expect(() => journalLegs({ type: 'emi', mode: 'cash', amountPaise: 100 })).toThrow(/needs a loan/);
    expect(() => journalLegs({ type: 'emi', mode: 'cash', amountPaise: 100, loanId: 'l', allocation: { principalPaise: 50, interestPaise: 40 } })).toThrow(/add up/);
    expect(() => journalLegs({ type: 'reversal', mode: 'system', amountPaise: 100 })).toThrow(/own flow/);
  });
});

describe('fiscal year and receipt numbers', () => {
  it('April to March', () => {
    expect(fiscalYear('2026-11-12')).toBe('2026-27');
    expect(fiscalYear('2027-03-31')).toBe('2026-27');
    expect(fiscalYear('2027-04-01')).toBe('2027-28');
    expect(fiscalYear('2099-06-01')).toBe('2099-00');
  });
  it('formats receipt numbers per series and year', () => {
    expect(receiptNo('RCPT', '2026-27', 123)).toBe('RCPT-2026-27-000123');
    expect(receiptNo('PAY', '2026-27', 45)).toBe('PAY-2026-27-000045');
  });
});
