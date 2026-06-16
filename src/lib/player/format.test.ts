import { describe, it, expect } from 'vitest';
import { fmt, resolveDuration } from './format';

describe('fmt (E1: non-finite / negative safe)', () => {
  it('formats normal durations as m:ss', () => {
    expect(fmt(0)).toBe('0:00');
    expect(fmt(5)).toBe('0:05');
    expect(fmt(65)).toBe('1:05');
    expect(fmt(3599)).toBe('59:59');
  });

  it('collapses NaN to 0:00 (was "NaN:NaN")', () => {
    expect(fmt(NaN)).toBe('0:00');
  });

  it('collapses Infinity to 0:00', () => {
    expect(fmt(Infinity)).toBe('0:00');
    expect(fmt(-Infinity)).toBe('0:00');
  });

  it('collapses negative input to 0:00', () => {
    expect(fmt(-5)).toBe('0:00');
  });
});

describe('resolveDuration (E1: finite-only fallback chain)', () => {
  it('prefers a finite positive element duration', () => {
    expect(resolveDuration(120, 100)).toBe(120);
  });

  it('falls back to meta when element duration is NaN', () => {
    expect(resolveDuration(NaN, 100)).toBe(100);
  });

  it('falls back to meta when element duration is 0 (not yet known)', () => {
    expect(resolveDuration(0, 100)).toBe(100);
  });

  it('returns 0 when meta durationSec is NaN and element duration is NaN (no NaN leak)', () => {
    const d = resolveDuration(NaN, NaN);
    expect(Number.isFinite(d)).toBe(true);
    expect(d).toBe(0);
  });

  it('returns 0 when both inputs are undefined', () => {
    expect(resolveDuration(undefined, undefined)).toBe(0);
  });

  it('never returns Infinity', () => {
    expect(resolveDuration(Infinity, Infinity)).toBe(0);
  });
});
