import { describe, it, expect } from 'vitest';
import { generateSecret, otpauthUri, verifyCode, generateCode, TOTP_ISSUER } from './totp';

describe('generateSecret', () => {
  it('returns a non-empty Base32 string', () => {
    const s = generateSecret();
    expect(s).toMatch(/^[A-Z2-7]+=*$/);
    expect(s.length).toBeGreaterThan(10);
  });

  it('returns a unique value each call', () => {
    expect(generateSecret()).not.toBe(generateSecret());
  });
});

describe('otpauthUri', () => {
  it('includes the issuer, username, and secret', () => {
    const secret = generateSecret();
    const uri = otpauthUri('alice', secret);
    expect(uri).toMatch(/^otpauth:\/\/totp\//);
    expect(uri).toContain(encodeURIComponent(TOTP_ISSUER));
    expect(uri).toContain('alice');
    expect(uri).toContain(`secret=${secret}`);
  });

  it('uses TOTP_ISSUER = "Music"', () => {
    expect(TOTP_ISSUER).toBe('Music');
  });
});

describe('verifyCode', () => {
  it('accepts a valid code generated for the same secret', () => {
    const secret = generateSecret();
    const code = generateCode(secret);
    expect(verifyCode(secret, code)).toBe(true);
  });

  it('rejects an incorrect 6-digit code', () => {
    const secret = generateSecret();
    // Use 999999 — valid format but almost certainly wrong
    // (unless by extreme coincidence — practically impossible)
    const code = generateCode(secret);
    const wrong = code === '999999' ? '000000' : '999999';
    expect(verifyCode(secret, wrong)).toBe(false);
  });

  it('rejects a code from a different secret', () => {
    const s1 = generateSecret();
    const s2 = generateSecret();
    const code = generateCode(s1);
    const code2 = generateCode(s2);
    // Only fails if the two happen to collide — negligible chance
    if (code !== code2) {
      expect(verifyCode(s2, code)).toBe(false);
    }
  });

  it('strips whitespace from the code before verifying', () => {
    const secret = generateSecret();
    const code = generateCode(secret);
    // Simulate a user typing "123 456"
    const spacedCode = `${code.slice(0, 3)} ${code.slice(3)}`;
    expect(verifyCode(secret, spacedCode)).toBe(true);
  });

  it('returns false for an empty string', () => {
    const secret = generateSecret();
    expect(verifyCode(secret, '')).toBe(false);
  });

  it('returns false for a clearly garbage code', () => {
    const secret = generateSecret();
    expect(verifyCode(secret, 'notacode')).toBe(false);
  });
});
