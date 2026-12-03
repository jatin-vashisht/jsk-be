import { DEFAULT_LIMIT_COUNTS } from '../settings/settings.schema';
import { counted, limitKind, limitStatus, parseTopUpBatch, topUpBatchId } from './limits-rules';

describe('daily limit rules', () => {
  it('which kind of limit an entry uses: cash by type, transfers between own accounts, nothing for UPI / cheque / NEFT', () => {
    expect(limitKind('deposit', 'cash')).toBe('deposits');
    expect(limitKind('withdrawal', 'cash')).toBe('withdrawals');
    expect(limitKind('fee', 'cash')).toBe('fees');
    expect(limitKind('share', 'cash')).toBe('fees');
    expect(limitKind('emi', 'cash')).toBe('emis');
    expect(limitKind('disbursal', 'cash')).toBe('loanPayouts');
    expect(limitKind('deposit', 'transfer')).toBe('transfers');
    for (const mode of ['upi', 'cheque', 'neft', 'auto_debit', 'system']) expect(limitKind('deposit', mode)).toBeNull();
    expect(limitKind('interest', 'cash')).toBeNull();
  });

  it('counted when the society rule and the staff member’s own setting both say so', () => {
    expect(counted('deposits', DEFAULT_LIMIT_COUNTS, null)).toBe(true);
    expect(counted('transfers', DEFAULT_LIMIT_COUNTS, null)).toBe(false);
    expect(counted('deposits', { ...DEFAULT_LIMIT_COUNTS, deposits: false }, null)).toBe(false);
    expect(counted('deposits', DEFAULT_LIMIT_COUNTS, { deposits: false, withdrawals: true, emis: true, fees: true, transfers: false })).toBe(false);
    // The staff profile has no "loan payouts" switch: the society rule decides.
    expect(counted('loanPayouts', DEFAULT_LIMIT_COUNTS, { deposits: true, withdrawals: true, emis: true, fees: true, transfers: false })).toBe(true);
    expect(counted(null, DEFAULT_LIMIT_COUNTS, null)).toBe(false);
  });

  it('status for the screens', () => {
    expect(limitStatus({ limitPaise: 0, usedPaise: 0 }, 90)).toBe('not_topped_up');
    expect(limitStatus({ limitPaise: 1_000_00, usedPaise: 500_00 }, 90)).toBe('on_duty');
    expect(limitStatus({ limitPaise: 1_000_00, usedPaise: 900_00 }, 90)).toBe('almost_used');
    expect(limitStatus({ limitPaise: 1_000_00, usedPaise: 1_000_00 }, 90)).toBe('exhausted');
    expect(limitStatus({ limitPaise: 1_000_00, usedPaise: 1_200_00 }, 90)).toBe('exhausted');
  });

  it('a top-up batch has one id the approval code is bound to (sorted, staff no = paise)', () => {
    const id = topUpBatchId([
      { staffNo: 'stf-009', amountPaise: 25_000_00 },
      { staffNo: 'STF-004', amountPaise: 50_000_00 },
    ]);
    expect(id).toBe('STF-004=5000000;STF-009=2500000');
    expect(parseTopUpBatch(id)).toEqual([
      { staffNo: 'STF-004', amountPaise: 50_000_00 },
      { staffNo: 'STF-009', amountPaise: 25_000_00 },
    ]);
    for (const bad of ['', 'STF-004', 'STF-004=abc', 'STF-004=-5', 'STF-004=100;STF-004=200', 'x=1']) expect(parseTopUpBatch(bad)).toBeNull();
  });
});
