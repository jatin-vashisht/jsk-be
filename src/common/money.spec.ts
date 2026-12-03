import { deepDiff, rupees } from './money';

describe('rupees (Indian digit grouping)', () => {
  it('groups lakhs and crores the Indian way', () => {
    expect(rupees(50_000_00)).toBe('₹50,000');
    expect(rupees(2_00_000_00)).toBe('₹2,00,000');
    expect(rupees(1_00_00_000_00)).toBe('₹1,00,00,000');
    expect(rupees(0)).toBe('₹0');
  });
  it('shows paise only when there are some', () => {
    expect(rupees(100_50)).toBe('₹100.50');
    expect(rupees(-250_00)).toBe('-₹250');
  });
});

describe('deepDiff (audit before/after)', () => {
  it('keeps only the keys in `after` whose values changed, recursing into objects', () => {
    const before = { a: 1, b: 'x', c: { d: true, e: false }, f: [1, 2], g: null };
    expect(deepDiff(before, { a: 1, b: 'y', c: { d: true, e: true }, f: [1, 2], g: 'now' })).toEqual({
      before: { b: 'x', c: { e: false }, g: null },
      after: { b: 'y', c: { e: true }, g: 'now' },
    });
  });
  it('returns empty objects when nothing changed, and treats missing as null', () => {
    expect(deepDiff({ a: 1 }, { a: 1 })).toEqual({ before: {}, after: {} });
    expect(deepDiff({}, { a: 2 })).toEqual({ before: { a: null }, after: { a: 2 } });
    expect(deepDiff({ a: [1] }, { a: [2] })).toEqual({ before: { a: [1] }, after: { a: [2] } });
  });
});

describe('deepDiff with unchanged nested objects', () => {
  it('leaves out a nested object whose values are all the same', () => {
    expect(deepDiff({ counts: { fees: true }, n: 1 }, { counts: { fees: true }, n: 2 })).toEqual({ before: { n: 1 }, after: { n: 2 } });
  });
});
