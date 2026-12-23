import { actionText, moduleLabel, WORDED_ACTIONS } from './audit-text';

describe('audit log wording (PRD §5.28)', () => {
  it('says what happened in the screen words', () => {
    expect(actionText('limits.requested', { amountPaise: 25_000_00 }, 'RD day')).toBe('Requested extra limit ₹25,000');
    expect(actionText('limits.topped_up', { amountPaise: 50_000_00 }, 'RD collection day')).toBe('Topped up limit +₹50,000 (RD collection day)');
    expect(actionText('loan.draft_saved', null, null)).toBe('Saved loan draft');
    expect(actionText('txn.countersign_requested', { amountPaise: 75_000_00 }, null)).toBe('Withdrawal ₹75,000 sent for countersign');
    expect(actionText('auth.login.succeeded', null, null)).toBe('Signed in (password + OTP)');
    expect(actionText('daybook.approved', { closingPaise: 3_08_150_00 }, null)).toBe('Approved day book · closing cash ₹3,08,150');
    expect(actionText('daybook.counted', { differencePaise: 0 }, null)).toBe('Counted cash · matched');
    expect(actionText('daybook.counted', { differencePaise: -100_00 }, null)).toBe('Counted cash · short ₹100');
    expect(actionText('daybook.counted', { differencePaise: 50_00 }, null)).toBe('Counted cash · excess ₹50');
    expect(actionText('member.registered', { fullName: 'Sunita Devi' }, null)).toBe('Registered member Sunita Devi');
    expect(actionText('txn.posted', { type: 'deposit', amountPaise: 2_000_00, mode: 'cash' }, null)).toBe('Deposit ₹2,000');
    expect(actionText('txn.posted', { type: 'withdrawal', amountPaise: 2_000_00, mode: 'neft' }, null)).toBe('Withdrawal ₹2,000 · NEFT');
    expect(actionText('txn.posted', { type: 'emi', amountPaise: 5_649_00, mode: 'cash' }, null)).toBe('EMI ₹5,649');
    expect(actionText('txn.posted', { type: 'disbursal', amountPaise: 1_000_00, mode: 'transfer' }, null)).toBe('Loan payout ₹1,000 · TRANSFER');
    expect(actionText('txn.reversed', null, 'Posted to the wrong member')).toBe('Reversed entry · Posted to the wrong member');
    expect(actionText('guarantors.notified', { guarantors: 1, automatic: true }, null)).toBe('Notified 1 guarantor (letter) · automatic');
    expect(actionText('guarantors.notified', { guarantors: 3 }, null)).toBe('Notified 3 guarantors (letter)');
    expect(actionText('report.exported', { fileName: 'trial-balance-2026-11-12.csv', rows: 13 }, null)).toBe('Generated report trial-balance-2026-11-12.csv · 13 rows');
    expect(actionText('file.viewed', { name: 'aadhaar.pdf', download: true }, null)).toBe('Downloaded aadhaar.pdf');
    expect(actionText('ticket.status_changed', { statusLabel: 'Resolved' }, null)).toBe('Ticket marked Resolved');
    expect(actionText('auth.login.refused', null, 'Outside login hours')).toBe('Sign-in refused · Outside login hours');
  });

  it('every worded action reads as a sentence, with or without its details', () => {
    const sample = { amountPaise: 1_000_00, closingPaise: 1_000_00, blockedPaise: 1_000_00, totalPaise: 1_000_00, netPaidPaise: 1_000_00, differencePaise: 0, name: 'file.pdf', fullName: 'A B', accountNo: 'SB-1', fileName: 'x.csv', rows: 3, guarantors: 2, subject: 'S', status: 'open', type: 'deposit', mode: 'upi' };
    for (const code of WORDED_ACTIONS()) {
      for (const [data, reason] of [[sample, 'Because'], [null, null]] as const) {
        const text = actionText(code, data, reason);
        expect(text.length, code).toBeGreaterThan(3);
        expect(text, code).not.toMatch(/undefined|null|NaN/);
      }
    }
    expect(WORDED_ACTIONS().length).toBeGreaterThan(55);
  });

  it('never hides an action it has no wording for', () => {
    expect(actionText('something.new_happened', null, null)).toBe('Something new happened');
  });

  it('names modules like the filter', () => {
    expect(moduleLabel('limits')).toBe('Daily Top-up');
    expect(moduleLabel('cash')).toBe('Transactions');
    expect(moduleLabel('auth')).toBe('Login');
    expect(moduleLabel('widgets')).toBe('Widgets');
  });
});
