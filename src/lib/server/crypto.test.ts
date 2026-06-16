import { describe, it, expect } from 'vitest';
import { encryptSecret, decryptSecret } from './crypto';

const KEY = 'a'.repeat(64); // 32 bytes hex

describe('secret encryption', () => {
  it('round-trips a value', () => {
    const enc = encryptSecret('hunter2', KEY);
    expect(enc).not.toContain('hunter2');
    expect(decryptSecret(enc, KEY)).toBe('hunter2');
  });

  it('produces different ciphertexts for same input (random IV)', () => {
    expect(encryptSecret('x', KEY)).not.toBe(encryptSecret('x', KEY));
  });

  it('rejects tampered ciphertext', () => {
    const enc = encryptSecret('x', KEY);
    const buf = Buffer.from(enc, 'base64');
    buf[buf.length - 1] ^= 0xff;
    expect(() => decryptSecret(buf.toString('base64'), KEY)).toThrow();
  });

  it('rejects a bad key length', () => {
    expect(() => encryptSecret('x', 'deadbeef')).toThrow(/SECRET_KEY/);
  });

  it('rejects ciphertext too short to contain iv and tag', () => {
    expect(() => decryptSecret(Buffer.from('abc').toString('base64'), KEY)).toThrow(/too short/);
  });
});
