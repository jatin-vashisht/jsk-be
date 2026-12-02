import { uuidv7 } from './ids';

describe('uuidv7', () => {
  it('produces RFC 9562 version-7 UUIDs', () => {
    expect(uuidv7()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('sorts by creation time (good for index locality)', () => {
    const a = uuidv7(new Date('2026-01-01T00:00:00Z'));
    const b = uuidv7(new Date('2026-01-01T00:00:01Z'));
    expect(a < b).toBe(true);
  });

  it('never repeats', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => uuidv7()));
    expect(ids.size).toBe(1000);
  });
});
