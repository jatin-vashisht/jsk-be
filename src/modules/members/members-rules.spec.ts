import { activityTitle, isNewMember, joinedRange, maskAccount, maskPan, registrationFees } from './members-rules';

describe('member rules', () => {
  it('masks PAN and bank account numbers', () => {
    expect(maskPan('234K')).toBe('XXXXXX234K');
    expect(maskPan(null)).toBeNull();
    expect(maskAccount('4590')).toBe('XXXX4590');
    expect(maskAccount(null)).toBeNull();
  });

  it('lists the registration fees from the society settings', () => {
    const fees = registrationFees(3, { admissionFeePaise: 150_00, shareValuePaise: 100_00, firstCompulsoryDepositPaise: 500_00, passbookFeePaise: 50_00 });
    expect(fees.lines.map((l) => [l.label, l.amountPaise])).toEqual([
      ['Admission fee', 150_00],
      ['Share capital (3 × ₹100)', 300_00],
      ['First compulsory deposit', 500_00],
      ['Passbook & ID card', 50_00],
    ]);
    expect(fees.totalPaise).toBe(1_000_00);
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
