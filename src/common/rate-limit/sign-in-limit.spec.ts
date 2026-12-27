import { SignInLimit, minutes } from './sign-in-limit';

describe('sign-in limit per IP', () => {
  it('allows max requests in a window, then refuses until the window ends; addresses are separate', () => {
    let t = 0;
    const limit = new SignInLimit(3, 60_000, () => t);
    expect([1, 2, 3].map(() => limit.take('1.2.3.4').ok)).toEqual([true, true, true]);
    expect(limit.take('1.2.3.4')).toEqual({ ok: false, retryAfterSeconds: 60 });
    expect(limit.take('5.6.7.8').ok).toBe(true);
    t = 60_000;
    expect(limit.take('1.2.3.4').ok).toBe(true);
  });
});

describe('minutes (the retry wording)', () => {
  it('says 1 minute, not 1 minutes', () => {
    expect(minutes(30)).toBe('1 minute');
    expect(minutes(61)).toBe('2 minutes');
    expect(minutes(900)).toBe('15 minutes');
  });
});
