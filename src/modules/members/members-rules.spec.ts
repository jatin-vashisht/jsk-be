import { activityTitle, isNewMember, joinedRange, maskAccount, maskPan, registrationFees } from './members-rules';

describe('member rules', () => {
  it('masks PAN and bank account numbers', () => {
    expect(maskPan('234K')).toBe('XXXXXX234K');
    expect(maskPan(null)).toBeNull();
    expect(maskAccount('4590')).toBe('XXXX4590');
    expect(maskAccount(null)).toBeNull();
  });

  it('the registration receipt lists the amounts typed on the form (no share capital); 0 stays a line', () => {
    const fees = registrationFees({ registrationFeePaise: 0, monthlyDepositPaise: 1_000_00, firstCompulsoryDepositPaise: 500_00, passbookFeePaise: 50_00 });
    expect(fees.lines.map((l) => [l.label, l.amountPaise, l.target])).toEqual([
      ['Registration fee', 0, 'fee'],
      ['Monthly deposit', 1_000_00, 'savings'],
      ['First compulsory deposit', 500_00, 'compulsory'],
      ['Passbook & ID card', 50_00, 'fee'],
    ]);
    expect(fees.totalPaise).toBe(1_550_00); // the frame's Fee Summary: ₹1,550
  });

  it('turns the Joined filter into dates', () => {
    expect(joinedRange('any', '2026-11-12')).toEqual({});
    expect(joinedRange('30d', '2026-11-12')).toEqual({ from: '2026-10-13' });
    expect(joinedRange('12m', '2026-11-12')).toEqual({ from: '2025-11-12' });
    expect(joinedRange('over_1y', '2026-11-12')).toEqual({ before: '2025-11-12' });
  });

  it('a member is "New" for 30 days', () => {
    expect(isNewMember('2026-11-12', '2026-11-12')).toBe(true);
    expect(isNewMember('2026-10-14', '2026-11-12')).toBe(true);
    expect(isNewMember('2026-10-13', '2026-11-12')).toBe(false);
  });

  it('titles audit entries for the activity list', () => {
    expect(activityTitle('member.updated', { mobile: '9871266104', bankAccount: 'XXXX5678' })).toBe('Details updated: mobile, bank account');
    expect(activityTitle('member.updated', { city: 'New Delhi', zzz: 1, mobile: '9871266104' })).toBe('Details updated: mobile, city, zzz');
    expect(activityTitle('member.updated', null)).toBe('Details updated: ');
    expect(activityTitle('member.updated', { somethingNew: 1 })).toBe('Details updated: somethingNew');
    expect(activityTitle('member.approved', null)).toBe('Membership approved (resolution )');
    expect(activityTitle('member.rejected', null)).toBe('Application rejected');
    expect(activityTitle('member.other', null)).toBe('member.other');
  });
});
