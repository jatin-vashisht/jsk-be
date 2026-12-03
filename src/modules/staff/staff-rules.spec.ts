import { ageOn, LOGIN_HOURS, loginHoursLabel, maskAadhaar, nextStaffNo, startPagesFor, temporaryPassword, withinLoginHours } from './staff-rules';

const ist = (iso: string) => new Date(`${iso}+05:30`);

describe('temporary passwords', () => {
  it('are 10 characters and meet the password policy (a letter and a number)', () => {
    for (let i = 0; i < 200; i++) {
      const p = temporaryPassword();
      expect(p).toHaveLength(10);
      expect(p).toMatch(/[A-Za-z]/);
      expect(p).toMatch(/\d/);
      expect(p).not.toMatch(/[0O1lI]/); // nothing easy to misread when handed over
    }
  });

  it('are random', () => {
    expect(new Set(Array.from({ length: 100 }, temporaryPassword)).size).toBe(100);
  });
});

describe('allowed login hours (Asia/Kolkata)', () => {
  it('has the three presets from the Add staff form', () => {
    expect(Object.keys(LOGIN_HOURS)).toEqual(['tue_sun_10_19', 'mon_sat_9_18', 'all_days_8_20']);
    expect(loginHoursLabel('tue_sun_10_19')).toBe('10:00 AM – 7:00 PM · Tue–Sun');
  });

  it('Tue–Sun 10–7: closed on Monday and outside the hours', () => {
    expect(withinLoginHours('tue_sun_10_19', ist('2026-11-12T10:00:00'), 'Asia/Kolkata')).toBe(true); // Thu
    expect(withinLoginHours('tue_sun_10_19', ist('2026-11-12T18:59:00'), 'Asia/Kolkata')).toBe(true);
    expect(withinLoginHours('tue_sun_10_19', ist('2026-11-12T19:00:00'), 'Asia/Kolkata')).toBe(false);
    expect(withinLoginHours('tue_sun_10_19', ist('2026-11-12T09:59:00'), 'Asia/Kolkata')).toBe(false);
    expect(withinLoginHours('tue_sun_10_19', ist('2026-11-16T12:00:00'), 'Asia/Kolkata')).toBe(false); // Monday
    expect(withinLoginHours('tue_sun_10_19', ist('2026-11-15T12:00:00'), 'Asia/Kolkata')).toBe(true); // Sunday
  });

  it('Mon–Sat 9–6: closed on Sunday', () => {
    expect(withinLoginHours('mon_sat_9_18', ist('2026-11-16T09:00:00'), 'Asia/Kolkata')).toBe(true);
    expect(withinLoginHours('mon_sat_9_18', ist('2026-11-15T12:00:00'), 'Asia/Kolkata')).toBe(false);
  });

  it('field staff: every day 8–8; uses India time even when UTC is a different day', () => {
    expect(withinLoginHours('all_days_8_20', new Date('2026-11-12T02:31:00Z'), 'Asia/Kolkata')).toBe(true); // 08:01 IST
    expect(withinLoginHours('all_days_8_20', new Date('2026-11-12T14:31:00Z'), 'Asia/Kolkata')).toBe(false); // 20:01 IST
  });

  it('no preset means no restriction (super admin)', () => {
    expect(withinLoginHours(null, ist('2026-11-16T03:00:00'), 'Asia/Kolkata')).toBe(true);
  });
});

describe('small helpers', () => {
  it('age in whole years on a date', () => {
    expect(ageOn('2008-11-12', '2026-11-12')).toBe(18);
    expect(ageOn('2008-11-13', '2026-11-12')).toBe(17);
    expect(ageOn('1990-02-28', '2026-11-12')).toBe(36);
  });

  it('masks Aadhaar to the last 4 digits', () => {
    expect(maskAadhaar('6218')).toBe('XXXX XXXX 6218');
    expect(maskAadhaar(null)).toBeNull();
  });

  it('next staff ID after the highest existing one', () => {
    expect(nextStaffNo(['STF-001', 'STF-012', 'STF-003'])).toBe('STF-013');
    expect(nextStaffNo([])).toBe('STF-001');
    expect(nextStaffNo(['STF-999'])).toBe('STF-1000');
  });
});

describe('startPagesFor (My profile → Start page after login)', () => {
  it('everyone can start on the dashboard; other pages need the matching permission', () => {
    expect(startPagesFor(new Set(['members.view'])).map((p) => p.value)).toEqual(['dashboard', 'members']);
    expect(startPagesFor(new Set(['members.view', 'loans.view', 'cash.post'])).map((p) => p.value)).toEqual(['dashboard', 'members', 'loans', 'transactions']);
    expect(startPagesFor(new Set(['reports.view'])).map((p) => p.value)).toEqual(['dashboard', 'transactions']);
    expect(startPagesFor(new Set())).toEqual([{ value: 'dashboard', label: 'Dashboard' }]);
  });
});
