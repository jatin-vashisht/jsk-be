import { randomBytes } from 'node:crypto';
import { FieldCipher } from './crypto';

const key = randomBytes(32).toString('base64');

describe('FieldCipher (AES-256-GCM for Aadhaar, PAN, bank account numbers)', () => {
  const cipher = new FieldCipher(key);

  it('round-trips a value', () => {
    expect(cipher.decrypt(cipher.encrypt('234567890123'))).toBe('234567890123');
  });

  it('never produces the same ciphertext twice (random IV) and never contains the plain value', () => {
    const a = cipher.encrypt('234567890123');
    const b = cipher.encrypt('234567890123');
    expect(a).not.toBe(b);
    expect(a).not.toContain('234567890123');
    expect(a.startsWith('v1:')).toBe(true);
  });

  it('detects tampering', () => {
    const [v, iv, tag, ct] = cipher.encrypt('ABCDE1234F').split(':');
    const flipped = Buffer.from(ct, 'base64');
    flipped[0] ^= 1;
    expect(() => cipher.decrypt([v, iv, tag, flipped.toString('base64')].join(':'))).toThrow();
  });

  it('cannot be read with another key', () => {
    expect(() => new FieldCipher(randomBytes(32).toString('base64')).decrypt(cipher.encrypt('x'))).toThrow();
  });

  it('keyed hash: same input → same hash (for duplicate checks), different from the input', () => {
    expect(cipher.hash('234567890123')).toBe(cipher.hash('234567890123'));
    expect(cipher.hash('234567890123')).not.toBe(cipher.hash('234567890124'));
    expect(cipher.hash('234567890123')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects values that are not in the v1 format', () => {
    expect(() => cipher.decrypt('plain-text')).toThrow(/Unrecognised/);
    expect(() => cipher.decrypt('v2:a:b:c')).toThrow(/Unrecognised/);
  });

  it('rejects a key that is not 32 bytes', () => {
    expect(() => new FieldCipher(randomBytes(16).toString('base64'))).toThrow(/32 bytes/);
  });
});
