import { dayActions, differenceText, headOf, voucherDetail } from './daybook-rules';

describe('day book rules', () => {
  it('puts each voucher under its head; a reversal under the head of the entry it undoes', () => {
    expect(headOf({ type: 'deposit', product: 'SB' })).toBe('Savings');
    expect(headOf({ type: 'deposit', product: 'RD' })).toBe('Recurring deposits');
    expect(headOf({ type: 'deposit', product: 'FD' })).toBe('Fixed deposits');
    expect(headOf({ type: 'deposit', product: 'CD' })).toBe('Compulsory deposits');
    expect(headOf({ type: 'withdrawal', product: 'SB' })).toBe('Savings');
    expect(headOf({ type: 'emi', product: null })).toBe('EMI collections');
    expect(headOf({ type: 'disbursal', product: 'SB' })).toBe('Loans issued');
    expect(headOf({ type: 'interest', product: 'FD' })).toBe('Interest paid');
    expect(headOf({ type: 'fee', product: null })).toBe('Admission & fees');
    expect(headOf({ type: 'share', product: 'SHARE' })).toBe('Admission & fees');
    expect(headOf({ type: 'deposit', product: 'SHARE' })).toBe('Admission & fees');
    expect(headOf({ type: 'transfer', product: null })).toBe('Savings');
    expect(headOf({ type: 'reversal', product: 'SB', original: { type: 'emi', product: null } })).toBe('EMI collections');
    expect(headOf({ type: 'reversal', product: 'SB', original: null })).toBe('Savings');
  });

  it('describes each voucher, with the mode when it is not cash', () => {
    const v = (type: string, extra: object = {}) => voucherDetail({ type, product: null, mode: 'cash', loanNo: null, accountNo: null, ...extra });
    expect(v('deposit', { product: 'SB' })).toBe('Savings deposit');
    expect(v('deposit', { product: 'RD' })).toBe('RD instalment');
    expect(v('deposit', { product: 'FD', mode: 'neft' })).toBe('New FD · NEFT');
    expect(v('deposit', { product: 'CD', mode: 'auto_debit' })).toBe('Compulsory deposit · Auto-debit');
    expect(v('withdrawal', { product: 'SB', mode: 'upi' })).toBe('Savings withdrawal · UPI');
    expect(v('withdrawal', { product: 'FD', mode: 'transfer' })).toBe('FD closure · Transfer');
    expect(v('emi', { loanNo: 'LN-2026-0148' })).toBe('EMI · LN-2026-0148');
    expect(v('emi')).toBe('EMI');
    expect(v('disbursal', { loanNo: 'LN-2026-0149', mode: 'transfer' })).toBe('Loan issued · LN-2026-0149 · Transfer');
    expect(v('disbursal')).toBe('Loan issued');
    expect(v('fee')).toBe('Admission & fees');
    expect(v('share')).toBe('Shares');
    expect(v('interest', { accountNo: 'FD-0412', mode: 'system' })).toBe('Interest · FD-0412 · System');
    expect(v('interest')).toBe('Interest');
    expect(v('closure_payout', { mode: 'cheque' })).toBe('Closure payout · Cheque');
    expect(v('reversal', { originalVoucher: 'RCPT-2026-27-000004' })).toBe('Reversal of RCPT-2026-27-000004');
    expect(v('reversal')).toBe('Reversal');
    expect(v('transfer', { mode: 'transfer' })).toBe('Transfer · Transfer');
  });

  it('says whether the counted cash matched', () => {
    expect(differenceText(0)).toBe('matched');
    expect(differenceText(-250_00)).toBe('₹250 short');
    expect(differenceText(100_00)).toBe('₹100 excess');
  });

  it('counting until the day is closed (not ahead of time), approving once counted, reopening only today', () => {
    const both = { count: true, superAdmin: true };
    expect(dayActions('open', '2026-11-12', '2026-11-12', both)).toEqual({ count: true, approve: false, reopen: false });
    expect(dayActions('counted', '2026-11-12', '2026-11-12', both)).toEqual({ count: true, approve: true, reopen: false });
    expect(dayActions('approved', '2026-11-12', '2026-11-12', both)).toEqual({ count: false, approve: false, reopen: true });
    expect(dayActions('approved', '2026-11-11', '2026-11-12', both)).toEqual({ count: false, approve: false, reopen: false });
    expect(dayActions('open', '2026-11-13', '2026-11-12', both).count).toBe(false);
    expect(dayActions('open', '2026-11-11', '2026-11-12', both).count).toBe(true);
    expect(dayActions('counted', '2026-11-12', '2026-11-12', { count: true, superAdmin: false })).toEqual({ count: true, approve: false, reopen: false });
    expect(dayActions('open', '2026-11-12', '2026-11-12', { count: false, superAdmin: false })).toEqual({ count: false, approve: false, reopen: false });
  });
});
