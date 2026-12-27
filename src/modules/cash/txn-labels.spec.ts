import { counterLabel, parseArray, statusLabel, txnLabel } from './txn-labels';

const s = (type: string, status = 'completed', amount = '100', emi: string | null = null) => statusLabel({ type, status, amount_paise: amount, loan_emi_paise: emi });

describe('transaction labels', () => {
  it.each([
    [{ type: 'deposit', product: 'SB' }, 'Savings Deposit'],
    [{ type: 'deposit', product: 'CD' }, 'Compulsory Deposit'],
    [{ type: 'deposit', product: 'RD' }, 'RD Deposit'],
    [{ type: 'deposit', product: 'FD' }, 'FD Deposit'],
    [{ type: 'deposit', product: null }, 'Deposit'],
    [{ type: 'withdrawal', product: 'SB' }, 'Withdrawal'],
    [{ type: 'emi', product: null }, 'EMI Repayment'],
    [{ type: 'disbursal', product: null }, 'Loan Disbursal'],
    [{ type: 'fee', product: null }, 'Fee'],
    [{ type: 'share', product: 'SHARE' }, 'Share Capital'],
    [{ type: 'interest', product: 'SB' }, 'Interest Credit'],
    [{ type: 'closure_payout', product: 'CD' }, 'Closure Payout'],
    [{ type: 'reversal', product: null }, 'Reversal'],
    [{ type: 'transfer', product: null }, 'Transfer'],
  ])('txnLabel(%o) = %s', (row, label) => expect(txnLabel(row)).toBe(label));

  it('status wording follows the status first, then the type', () => {
    expect(s('deposit', 'pending_clearance')).toBe('Clearing');
    expect(s('withdrawal', 'pending_countersign')).toBe('Awaiting countersign');
    expect(s('deposit', 'failed')).toBe('Failed');
    expect(s('emi', 'reversed')).toBe('Reversed');
    expect(s('emi', 'completed', '50000', '106600')).toBe('Partial');
    expect(s('emi', 'completed', '106600', '106600')).toBe('Received');
    expect(s('emi', 'completed', '106600', null)).toBe('Received');
    expect(s('disbursal')).toBe('Processed');
    expect(s('withdrawal')).toBe('Paid out');
    expect(s('closure_payout')).toBe('Paid out');
    expect(s('fee')).toBe('Received');
  });

  it('cashier list wording', () => {
    expect(counterLabel({ type: 'deposit', product: 'RD', loan_no: null })).toBe('Deposit · RD');
    expect(counterLabel({ type: 'withdrawal', product: 'SB', loan_no: null })).toBe('Withdrawal · Savings');
    expect(counterLabel({ type: 'emi', product: null, loan_no: 'LN-2026-0021' })).toBe('EMI · LN-2026-0021');
    expect(counterLabel({ type: 'emi', product: null, loan_no: null })).toBe('EMI');
    expect(counterLabel({ type: 'disbursal', product: null, loan_no: 'LN-2026-0149' })).toBe('Loan disbursal · LN-2026-0149');
    expect(counterLabel({ type: 'fee', product: null, loan_no: null })).toBe('Fee');
    expect(counterLabel({ type: 'share', product: 'SHARE', loan_no: null })).toBe('Share Capital · Shares');
  });

  it('parses Postgres arrays in either form', () => {
    expect(parseArray(['cash', 'upi'])).toEqual(['cash', 'upi']);
    expect(parseArray('{cash,upi}')).toEqual(['cash', 'upi']);
    expect(parseArray('{NULL}')).toEqual([]);
    expect(parseArray(null)).toEqual([]);
  });
});

describe('txnLabel for part-payments', () => {
  it('names a part-payment, not "Transfer"', () => {
    expect(txnLabel({ type: 'part_payment', product: null })).toBe('Part-payment');
    expect(txnLabel({ type: 'transfer', product: null })).toBe('Transfer');
  });
});
