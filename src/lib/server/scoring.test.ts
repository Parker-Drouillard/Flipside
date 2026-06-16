import { describe, it, expect } from 'vitest';
import { computeScores, effectiveScore, type FeedbackEvent } from './scoring';

const NOW = Date.parse('2026-06-10T00:00:00Z');
const days = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

const ev = (over: Partial<FeedbackEvent>): FeedbackEvent => ({
  trackId: 't1', action: 'like', artist: 'A', genre: 'Rock', year: null, createdAt: days(0), ...over
});

describe('computeScores', () => {
  it('unrated tracks are neutral 0.5', () => {
    const s = computeScores([], NOW);
    expect(effectiveScore({ id: 'x', artist: 'Z', genre: null }, s)).toBeCloseTo(0.5);
  });

  it('likes raise, dislikes lower, score stays in (0,1)', () => {
    const s = computeScores([ev({}), ev({}), ev({ trackId: 't2', action: 'dislike' })], NOW);
    const t1 = s.tracks.get('t1')!;
    const t2 = s.tracks.get('t2')!;
    expect(t1.score).toBeGreaterThan(0.5);
    expect(t2.score).toBeLessThan(0.5);
    expect(t1.score).toBeLessThan(1);
    expect(t2.score).toBeGreaterThan(0);
  });

  it('explicit votes dominate passive signals', () => {
    const passive = computeScores(
      Array.from({ length: 5 }, (_, i) => ev({ trackId: 'p', action: 'completed', createdAt: days(i) })),
      NOW
    ).tracks.get('p')!;
    const explicit = computeScores([ev({ trackId: 'e', action: 'like' })], NOW).tracks.get('e')!;
    expect(explicit.score).toBeGreaterThan(passive.score);
  });

  it('old feedback decays toward neutral', () => {
    const fresh = computeScores([ev({})], NOW).tracks.get('t1')!;
    const stale = computeScores([ev({ createdAt: days(360) })], NOW).tracks.get('t1')!;
    expect(stale.score).toBeLessThan(fresh.score);
    expect(stale.score).toBeGreaterThan(0.5);
  });

  it('confidence grows with evidence', () => {
    const one = computeScores([ev({})], NOW).tracks.get('t1')!;
    const ten = computeScores(Array.from({ length: 10 }, () => ev({})), NOW).tracks.get('t1')!;
    expect(ten.confidence).toBeGreaterThan(one.confidence);
  });

  it('flags ban after 3+ raw dislikes with low score', () => {
    const s = computeScores(Array.from({ length: 3 }, () => ev({ action: 'dislike' })), NOW);
    expect(s.tracks.get('t1')!.banned).toBe(true);
  });

  it('served events do not affect score', () => {
    const s = computeScores(Array.from({ length: 20 }, () => ev({ action: 'served' })), NOW);
    expect(s.tracks.get('t1')?.score ?? 0.5).toBeCloseTo(0.5);
  });

  it('aggregates artist and genre scores', () => {
    const s = computeScores([ev({}), ev({ trackId: 't2', artist: 'A' })], NOW);
    expect(s.artists.get('a')!.score).toBeGreaterThan(0.5); // keys lowercased
    expect(s.genres.get('rock')!.score).toBeGreaterThan(0.5);
  });
});

describe('effectiveScore generalization', () => {
  it('pulls unrated tracks toward their artist score at reduced strength', () => {
    const s = computeScores(Array.from({ length: 6 }, (_, i) => ev({ trackId: `t${i}`, artist: 'A' })), NOW);
    const sameArtist = effectiveScore({ id: 'new', artist: 'A', genre: null }, s);
    const stranger = effectiveScore({ id: 'new2', artist: 'Z', genre: null }, s);
    expect(sameArtist).toBeGreaterThan(stranger);
    expect(sameArtist).toBeLessThan(s.tracks.get('t0')!.score); // reduced strength, not full
  });

  it('genre influence is weaker than artist influence', () => {
    const s = computeScores(Array.from({ length: 6 }, (_, i) => ev({ trackId: `t${i}`, artist: 'A', genre: 'Rock' })), NOW);
    const viaArtist = effectiveScore({ id: 'x', artist: 'A', genre: null }, s);
    const viaGenre = effectiveScore({ id: 'y', artist: 'Z', genre: 'Rock' }, s);
    expect(viaArtist).toBeGreaterThan(viaGenre);
    expect(viaGenre).toBeGreaterThan(0.5);
  });

  it('a rated track uses its own score, not propagation', () => {
    const s = computeScores([ev({ trackId: 'bad', action: 'dislike', artist: 'A' }), ...Array.from({ length: 6 }, (_, i) => ev({ trackId: `t${i}`, artist: 'A' }))], NOW);
    expect(effectiveScore({ id: 'bad', artist: 'A', genre: null }, s)).toBeLessThan(0.5);
  });
});

describe('decade generalization', () => {
  it('six liked 1968-1972 tracks score an unrated 1969 track above an unrated 1995 track (artist/genre distinct)', () => {
    // Build events with distinct artists and genres to isolate the decade signal.
    const sixties = Array.from({ length: 6 }, (_, i) =>
      ev({ trackId: `t${i}`, artist: `Artist${i}`, genre: `Genre${i}`, year: 1968 + i })
    );
    const s = computeScores(sixties, NOW);
    const score69 = effectiveScore({ id: 'new69', artist: 'OtherArtist', genre: 'OtherGenre', year: 1969 }, s);
    const score95 = effectiveScore({ id: 'new95', artist: 'OtherArtist2', genre: 'OtherGenre2', year: 1995 }, s);
    expect(score69).toBeGreaterThan(score95);
    expect(score69).toBeGreaterThan(0.5);
    expect(score95).toBeCloseTo(0.5);
  });

  it('decade influence is weaker than artist influence', () => {
    const events = Array.from({ length: 6 }, (_, i) =>
      ev({ trackId: `t${i}`, artist: 'A', genre: `Genre${i}`, year: 1970 + i })
    );
    const s = computeScores(events, NOW);
    const viaArtist = effectiveScore({ id: 'x', artist: 'A', genre: null, year: null }, s);
    const viaDecade = effectiveScore({ id: 'y', artist: 'OtherArtist', genre: null, year: 1972 }, s);
    expect(viaArtist).toBeGreaterThan(viaDecade);
    expect(viaDecade).toBeGreaterThan(0.5);
  });

  it('no year on song → decade has no effect', () => {
    const events = Array.from({ length: 6 }, (_, i) =>
      ev({ trackId: `t${i}`, artist: `A${i}`, genre: `G${i}`, year: 1970 })
    );
    const s = computeScores(events, NOW);
    const withYear = effectiveScore({ id: 'x', artist: 'Other', genre: null, year: 1970 }, s);
    const withoutYear = effectiveScore({ id: 'y', artist: 'Other', genre: null, year: null }, s);
    expect(withYear).toBeGreaterThan(withoutYear);
    expect(withoutYear).toBeCloseTo(0.5);
  });
});
