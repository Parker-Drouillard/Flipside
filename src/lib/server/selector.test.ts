import { describe, it, expect } from 'vitest';
import { pickNext, type Candidate } from './selector';

const c = (id: string, score = 0.5, artist = `art-${id}`): Candidate => ({ id, artist, effectiveScore: score, banned: false });

// Deterministic LCG for tests.
function lcg(seed: number) {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

describe('pickNext', () => {
  it('returns null with no eligible candidates', () => {
    expect(pickNext([], { temperature: 0.35, recentIds: new Set(), lastArtist: null, rng: lcg(1) })).toBeNull();
  });

  it('excludes recent tracks and banned tracks', () => {
    const cands = [c('a'), { ...c('b'), banned: true }, c('x')];
    for (let i = 0; i < 50; i++) {
      const pick = pickNext(cands, { temperature: 0.35, recentIds: new Set(['a']), lastArtist: null, rng: lcg(i + 1) })!;
      expect(pick.id).toBe('x');
    }
  });

  it('avoids back-to-back same artist when alternatives exist', () => {
    const cands = [c('a1', 0.9, 'Same'), c('b1', 0.5, 'Other')];
    for (let i = 0; i < 50; i++) {
      const pick = pickNext(cands, { temperature: 0.35, recentIds: new Set(), lastArtist: 'Same', rng: lcg(i + 1) })!;
      expect(pick.artist).toBe('Other');
    }
  });

  it('falls back to same artist when it is the only option', () => {
    const pick = pickNext([c('a1', 0.9, 'Same')], { temperature: 0.35, recentIds: new Set(), lastArtist: 'Same', rng: lcg(7) });
    expect(pick?.id).toBe('a1');
  });

  it('low temperature strongly prefers high scores', () => {
    const cands = [c('hi', 0.95), c('lo', 0.05)];
    // T=0.1: w_hi=e^9.5≈13360, w_lo floored to mean*0.05≈334 → p(hi)≈97.6%, E[hi]≈390/400.
    const rng = lcg(12345);
    let hi = 0;
    for (let i = 0; i < 400; i++) if (pickNext(cands, { temperature: 0.1, recentIds: new Set(), lastArtist: null, rng })!.id === 'hi') hi++;
    expect(hi).toBeGreaterThan(370);
  });

  it('high temperature approaches uniform', () => {
    const cands = [c('hi', 0.95), c('lo', 0.05)];
    // T=2: w_hi=e^0.475≈1.61, w_lo=e^0.025≈1.03 → p(hi)≈61%, E[hi]≈244/400, σ≈10.
    const rng = lcg(54321);
    let hi = 0;
    for (let i = 0; i < 400; i++) if (pickNext(cands, { temperature: 2, recentIds: new Set(), lastArtist: null, rng })!.id === 'hi') hi++;
    expect(hi).toBeGreaterThan(190);
    expect(hi).toBeLessThan(300);
  });

  it('probability floor keeps low-scored tracks surfacing (anti-loop)', () => {
    const cands = [c('hi', 0.95), ...Array.from({ length: 9 }, (_, i) => c(`lo${i}`, 0.05))];
    // T=0.1: w_hi≈13360, each lo floored to mean*0.05≈67, combined lo ≈ 602 → p(lo)≈4.3%, E[lo]≈26/600, σ≈5.
    const rng = lcg(99999);
    let lo = 0;
    for (let i = 0; i < 600; i++) if (pickNext(cands, { temperature: 0.1, recentIds: new Set(), lastArtist: null, rng })!.id !== 'hi') lo++;
    expect(lo).toBeGreaterThan(8);   // floor prevents extinction
    expect(lo).toBeLessThan(80);
  });
});
