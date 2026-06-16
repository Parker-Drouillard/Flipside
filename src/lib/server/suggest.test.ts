import { describe, it, expect } from 'vitest';
import { profileOf, scoreCandidate, suggest } from './suggest';
import type { SubsonicSong } from './subsonic';

const song = (over: Partial<SubsonicSong> = {}): SubsonicSong => ({
  id: 's1',
  title: 'Track',
  artist: 'Artist',
  genre: 'Rock',
  year: 2005,
  ...over,
});

describe('profileOf', () => {
  it('counts artists, genres, and decades (normalized lowercase)', () => {
    const songs = [
      song({ id: 's1', artist: 'Band A', genre: 'Rock', year: 2001 }),
      song({ id: 's2', artist: 'band a', genre: 'rock', year: 2009 }), // same lowercase
      song({ id: 's3', artist: 'Band B', genre: 'Pop', year: 2010 }),
    ];
    const p = profileOf(songs);
    expect(p.artists.get('band a')).toBe(2);
    expect(p.artists.get('band b')).toBe(1);
    expect(p.genres.get('rock')).toBe(2);
    expect(p.genres.get('pop')).toBe(1);
    // 2001 and 2009 both → decade '2000'
    expect(p.decades.get('2000')).toBe(2);
    expect(p.decades.get('2010')).toBe(1);
  });

  it('ignores missing fields', () => {
    const p = profileOf([{ artist: undefined, genre: undefined, year: undefined }]);
    expect(p.artists.size).toBe(0);
    expect(p.genres.size).toBe(0);
    expect(p.decades.size).toBe(0);
  });
});

describe('scoreCandidate', () => {
  it('artist match (count 2) outranks genre-only match (count 1)', () => {
    const profile = profileOf([
      song({ artist: 'Favorite', genre: 'Jazz', year: 1980 }),
      song({ artist: 'Favorite', genre: 'Jazz', year: 1985 }),
    ]);
    const artistSong = song({ artist: 'Favorite', genre: 'Other', year: 2020 });
    const genreSong = song({ artist: 'Nobody', genre: 'Jazz', year: 2020 });
    expect(scoreCandidate(artistSong, profile)).toBeGreaterThan(scoreCandidate(genreSong, profile));
  });

  it('uses count weighting: 2 artist appearances score higher than 1', () => {
    const profileSingle = profileOf([song({ artist: 'Band', genre: 'Pop', year: 2000 })]);
    const profileDouble = profileOf([
      song({ artist: 'Band', genre: 'Pop', year: 2000 }),
      song({ artist: 'Band', genre: 'Pop', year: 2000 }),
    ]);
    const c = song({ artist: 'Band', genre: 'Other', year: 2020 });
    expect(scoreCandidate(c, profileDouble)).toBeGreaterThan(scoreCandidate(c, profileSingle));
  });

  it('returns 0 when nothing matches', () => {
    const profile = profileOf([song({ artist: 'X', genre: 'Y', year: 1990 })]);
    expect(scoreCandidate(song({ artist: 'Z', genre: 'W', year: 2020 }), profile)).toBe(0);
  });
});

describe('suggest', () => {
  it('excludes ids already in the playlist', () => {
    const playlist = [song({ id: 'p1', artist: 'Band', genre: 'Rock', year: 2000 })];
    const candidates = [
      song({ id: 'p1', artist: 'Band', genre: 'Rock', year: 2000 }), // same id
      song({ id: 'c1', artist: 'Band', genre: 'Rock', year: 2000 }),
    ];
    const result = suggest(playlist, candidates);
    expect(result.map((s) => s.id)).not.toContain('p1');
    expect(result.map((s) => s.id)).toContain('c1');
  });

  it('excludes zero-score songs', () => {
    const playlist = [song({ id: 'p1', artist: 'Band', genre: 'Rock', year: 2000 })];
    const candidates = [
      song({ id: 'c1', artist: 'Other', genre: 'Jazz', year: 1960 }), // nothing matches
    ];
    expect(suggest(playlist, candidates)).toHaveLength(0);
  });

  it('respects the limit', () => {
    const playlist = [song({ id: 'p1', artist: 'Band', genre: 'Rock', year: 2000 })];
    const candidates = Array.from({ length: 20 }, (_, i) =>
      song({ id: `c${i}`, artist: 'Band', genre: 'Rock', year: 2000 })
    );
    expect(suggest(playlist, candidates, 5)).toHaveLength(5);
  });

  it('sorts by score descending', () => {
    const playlist = [
      song({ id: 'p1', artist: 'TopArtist', genre: 'Rock', year: 2000 }),
      song({ id: 'p2', artist: 'TopArtist', genre: 'Rock', year: 2000 }),
    ];
    const candidates = [
      song({ id: 'lo', artist: 'Other', genre: 'Rock', year: 2000 }),  // genre + decade
      song({ id: 'hi', artist: 'TopArtist', genre: 'Rock', year: 2000 }), // artist + genre + decade
    ];
    const result = suggest(playlist, candidates, 10);
    expect(result[0].id).toBe('hi');
  });
});
