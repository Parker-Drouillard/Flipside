import type { SubsonicSong } from './subsonic';

export interface VibeProfile {
  artists: Map<string, number>;
  genres: Map<string, number>;
  decades: Map<string, number>;
}

/** Build a vibe profile from a set of songs. Keys are normalized to lowercase. */
export function profileOf(songs: Pick<SubsonicSong, 'artist' | 'genre' | 'year'>[]): VibeProfile {
  const artists = new Map<string, number>();
  const genres = new Map<string, number>();
  const decades = new Map<string, number>();

  for (const s of songs) {
    if (s.artist) {
      const k = s.artist.toLowerCase();
      artists.set(k, (artists.get(k) ?? 0) + 1);
    }
    if (s.genre) {
      const k = s.genre.toLowerCase();
      genres.set(k, (genres.get(k) ?? 0) + 1);
    }
    if (s.year != null) {
      const k = String(Math.floor(s.year / 10) * 10);
      decades.set(k, (decades.get(k) ?? 0) + 1);
    }
  }

  return { artists, genres, decades };
}

/** Score a candidate against a vibe profile.
 *  2 * artist_count  +  1 * genre_count  +  0.5 * decade_count
 *  Uses the count in the profile (not just presence) for weighting.
 */
export function scoreCandidate(song: SubsonicSong, p: VibeProfile): number {
  let score = 0;

  if (song.artist) {
    const c = p.artists.get(song.artist.toLowerCase()) ?? 0;
    score += 2 * c;
  }
  if (song.genre) {
    const c = p.genres.get(song.genre.toLowerCase()) ?? 0;
    score += 1 * c;
  }
  if (song.year != null) {
    const k = String(Math.floor(song.year / 10) * 10);
    const c = p.decades.get(k) ?? 0;
    score += 0.5 * c;
  }

  return score;
}

/** Return up to `limit` suggestions from `candidates`, excluding songs already in
 *  `playlistSongs` (by id), requiring score > 0, sorted descending by score (stable). */
export function suggest(
  playlistSongs: SubsonicSong[],
  candidates: SubsonicSong[],
  limit = 10
): SubsonicSong[] {
  const inPlaylist = new Set(playlistSongs.map((s) => s.id));
  const profile = profileOf(playlistSongs);

  const scored: Array<{ song: SubsonicSong; score: number }> = [];
  for (const c of candidates) {
    if (inPlaylist.has(c.id)) continue;
    const score = scoreCandidate(c, profile);
    if (score > 0) scored.push({ song: c, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.song);
}
