import { describe, it, expect } from 'vitest';
import { songKey, albumKey, dedupeSongs, dedupeAlbums, compareQuality, isQualityUpgrade, type DedupeSong } from './dedupe';

const s = (over: Partial<DedupeSong> = {}): DedupeSong => ({
  id: 'id', title: 'Song', artist: 'Band', album: 'Hits', duration: 200, ...over
});

describe('songKey', () => {
  it('prefers the MusicBrainz id when present', () => {
    expect(songKey(s({ musicBrainzId: 'ABC' }))).toBe('mb:abc');
  });
  it('is case/space-insensitive on the fallback', () => {
    expect(songKey(s({ artist: ' Band ', title: 'SONG' }))).toBe(songKey(s()));
  });
  it('distinguishes different durations', () => {
    expect(songKey(s({ duration: 200 }))).not.toBe(songKey(s({ duration: 240 })));
  });
});

describe('dedupeSongs', () => {
  it('collapses two quality variants into one, keeping the lossless copy', () => {
    const mp3 = s({ id: 'mp3', suffix: 'mp3', bitRate: 320 });
    const flac = s({ id: 'flac', suffix: 'flac', bitRate: 1000 });
    const out = dedupeSongs([mp3, flac]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('flac');
  });
  it('keeps the higher bitrate among same-format copies', () => {
    const lo = s({ id: 'lo', suffix: 'mp3', bitRate: 128 });
    const hi = s({ id: 'hi', suffix: 'mp3', bitRate: 320 });
    expect(dedupeSongs([lo, hi])[0].id).toBe('hi');
  });
  it('merges by MBID even when other tags differ', () => {
    const a = s({ id: 'a', musicBrainzId: 'X', title: 'Song' });
    const b = s({ id: 'b', musicBrainzId: 'X', title: 'Song (Remaster)' });
    expect(dedupeSongs([a, b])).toHaveLength(1);
  });
  it('does not merge genuinely different tracks', () => {
    expect(dedupeSongs([s({ id: '1', title: 'A' }), s({ id: '2', title: 'B' })])).toHaveLength(2);
  });
  it('preserves first-occurrence order', () => {
    const out = dedupeSongs([s({ id: '1', title: 'A' }), s({ id: '2', title: 'B' }), s({ id: '3', title: 'A', suffix: 'flac' })]);
    expect(out.map((x) => x.title)).toEqual(['A', 'B']);
    expect(out[0].id).toBe('3'); // canonical upgraded to the flac copy, position unchanged
  });
});

describe('dedupeAlbums', () => {
  it('collapses same artist+album and prefers the entry with cover art', () => {
    const out = dedupeAlbums([
      { id: 'a', name: 'Hits', artist: 'Band' },
      { id: 'b', name: 'hits', artist: 'band', coverArt: 'art-b' }
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('b');
  });
  it('keeps distinct albums separate', () => {
    expect(dedupeAlbums([
      { id: 'a', name: 'Hits', artist: 'Band' },
      { id: 'b', name: 'Misses', artist: 'Band' }
    ])).toHaveLength(2);
  });
});

describe('compareQuality', () => {
  it('ranks lossless above any lossy regardless of bitrate', () => {
    expect(compareQuality({ suffix: 'flac' }, { suffix: 'mp3', bitRate: 320 })).toBeGreaterThan(0);
    expect(compareQuality({ suffix: 'mp3', bitRate: 320 }, { suffix: 'flac' })).toBeLessThan(0);
  });
  it('ranks by bitrate when both lossy', () => {
    expect(compareQuality({ suffix: 'mp3', bitRate: 320 }, { suffix: 'mp3', bitRate: 128 })).toBeGreaterThan(0);
  });
  it('falls back to size when format and bitrate tie', () => {
    expect(compareQuality({ suffix: 'flac', size: 2000 }, { suffix: 'flac', size: 1000 })).toBeGreaterThan(0);
  });
  it('returns 0 for equal-rank copies', () => {
    expect(compareQuality({ suffix: 'mp3', bitRate: 320, size: 500 }, { suffix: 'mp3', bitRate: 320, size: 500 })).toBe(0);
  });
});

describe('isQualityUpgrade', () => {
  it('is true when lossless replaces lossy', () => {
    expect(isQualityUpgrade({ suffix: 'flac' }, { suffix: 'mp3', bitRate: 320 })).toBe(true);
  });
  it('is true when a higher bitrate replaces a lower one', () => {
    expect(isQualityUpgrade({ suffix: 'mp3', bitRate: 320 }, { suffix: 'mp3', bitRate: 128 })).toBe(true);
  });
  it('is false for lossy replacing lossless', () => {
    expect(isQualityUpgrade({ suffix: 'mp3', bitRate: 320 }, { suffix: 'flac' })).toBe(false);
  });
  it('ignores byte size so a re-rip of the same format does NOT churn files', () => {
    expect(isQualityUpgrade({ suffix: 'flac', size: 9999 }, { suffix: 'flac', size: 100 })).toBe(false);
  });
});

describe('albumKey', () => {
  it('normalizes case and whitespace', () => {
    expect(albumKey(' Band ', 'HITS')).toBe(albumKey('band', 'hits'));
  });
});
