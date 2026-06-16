/**
 * Pure scoring math for stations (spec §4).
 * Score = Beta-mean of recency-weighted positive/negative evidence:
 *   score = (pos + 1) / (pos + neg + 2)        — neutral 0.5 with no evidence
 *   confidence = (pos + neg) / (pos + neg + 2) — 0 with no evidence, → 1 with much
 * Event weights (explicit dominates passive): like 1.0, dislike 1.0 (negative),
 * completed 0.1, skip 0.15 (negative), served 0 (history only).
 * Recency: each event's weight is halved every HALF_LIFE_DAYS.
 */
export interface FeedbackEvent {
  trackId: string;
  action: 'like' | 'dislike' | 'skip' | 'completed' | 'served';
  artist: string | null;
  genre: string | null;
  year: number | null;
  createdAt: string; // ISO or sqlite datetime (UTC)
}

export interface TrackScore {
  score: number;
  confidence: number;
  banned: boolean;
}

export interface Aggregate {
  score: number;
  confidence: number;
}

export interface StationScores {
  tracks: Map<string, TrackScore>;
  artists: Map<string, Aggregate>;
  genres: Map<string, Aggregate>;
  decades: Map<string, Aggregate>;
}

const HALF_LIFE_DAYS = 90;
const WEIGHTS: Record<FeedbackEvent['action'], number> = {
  like: 1.0, dislike: -1.0, completed: 0.1, skip: -0.15, served: 0
};
const BAN_DISLIKES = 3;
const BAN_SCORE = 0.25;
const ARTIST_STRENGTH = 0.5;
const GENRE_STRENGTH = 0.25;
const DECADE_STRENGTH = 0.15;

function parseUtc(s: string): number {
  // sqlite datetime('now') lacks a timezone suffix; treat as UTC.
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
}

interface Tally { pos: number; neg: number; rawDislikes: number; artist: string | null; genre: string | null; year: number | null; }

export function computeScores(events: FeedbackEvent[], nowMs: number): StationScores {
  const tallies = new Map<string, Tally>();
  for (const e of events) {
    const w = WEIGHTS[e.action];
    if (w === 0) continue;
    const ageDays = Math.max(0, (nowMs - parseUtc(e.createdAt)) / 86_400_000);
    const decayed = Math.abs(w) * Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
    let t = tallies.get(e.trackId);
    if (!t) tallies.set(e.trackId, (t = { pos: 0, neg: 0, rawDislikes: 0, artist: e.artist, genre: e.genre, year: e.year }));
    if (w > 0) t.pos += decayed; else t.neg += decayed;
    if (e.action === 'dislike') t.rawDislikes += 1;
    t.artist = e.artist ?? t.artist;
    t.genre = e.genre ?? t.genre;
    t.year = e.year ?? t.year;
  }

  const tracks = new Map<string, TrackScore>();
  const artistAcc = new Map<string, { sum: number; weight: number }>();
  const genreAcc = new Map<string, { sum: number; weight: number }>();
  const decadeAcc = new Map<string, { sum: number; weight: number }>();
  for (const [id, t] of tallies) {
    const score = (t.pos + 1) / (t.pos + t.neg + 2);
    const confidence = (t.pos + t.neg) / (t.pos + t.neg + 2);
    const banned = t.rawDislikes >= BAN_DISLIKES && score < BAN_SCORE;
    tracks.set(id, { score, confidence, banned });
    for (const [key, acc] of [
      [t.artist?.trim().toLowerCase(), artistAcc],
      [t.genre?.trim().toLowerCase(), genreAcc]
    ] as const) {
      if (!key) continue;
      const a = acc.get(key) ?? { sum: 0, weight: 0 };
      a.sum += score * confidence;
      a.weight += confidence;
      acc.set(key, a);
    }
    if (t.year != null) {
      const decadeKey = String(Math.floor(t.year / 10) * 10);
      const da = decadeAcc.get(decadeKey) ?? { sum: 0, weight: 0 };
      da.sum += score * confidence;
      da.weight += confidence;
      decadeAcc.set(decadeKey, da);
    }
  }

  const finalize = (acc: Map<string, { sum: number; weight: number }>): Map<string, Aggregate> => {
    const out = new Map<string, Aggregate>();
    for (const [k, a] of acc) {
      if (a.weight <= 0) continue;
      out.set(k, { score: a.sum / a.weight, confidence: a.weight / (a.weight + 1) });
    }
    return out;
  };

  return { tracks, artists: finalize(artistAcc), genres: finalize(genreAcc), decades: finalize(decadeAcc) };
}

/** Effective score for selection: own score if rated, else neutral pulled toward artist/genre/decade aggregates. */
export function effectiveScore(
  song: { id: string; artist: string | null; genre: string | null; year?: number | null },
  s: StationScores
): number {
  const own = s.tracks.get(song.id);
  if (own) return own.score;
  let score = 0.5;
  const a = song.artist ? s.artists.get(song.artist.trim().toLowerCase()) : undefined;
  if (a) score += (a.score - 0.5) * ARTIST_STRENGTH * a.confidence;
  const g = song.genre ? s.genres.get(song.genre.trim().toLowerCase()) : undefined;
  if (g) score += (g.score - 0.5) * GENRE_STRENGTH * g.confidence;
  if (song.year != null) {
    const decadeKey = String(Math.floor(song.year / 10) * 10);
    const d = s.decades.get(decadeKey);
    if (d) score += (d.score - 0.5) * DECADE_STRENGTH * d.confidence;
  }
  return Math.min(0.99, Math.max(0.01, score));
}

export function isBanned(trackId: string, s: StationScores): boolean {
  return s.tracks.get(trackId)?.banned ?? false;
}
