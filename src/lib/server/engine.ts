import type { Db } from './db';
import type { SubsonicSong } from './subsonic';
import { getStation, listFeedback, recordFeedback } from './stations';
import { computeScores, effectiveScore, isBanned, type FeedbackEvent } from './scoring';
import { pickNext, type Candidate } from './selector';

/** Minimal Subsonic surface the engine needs — injected so tests run without a server. */
export interface SongSource {
  getRandomSongs(size?: number): Promise<SubsonicSong[]>;
  getSong(id: string): Promise<SubsonicSong>;
}

const NO_REPEAT_WINDOW = 30;
const POOL_SIZE = 300;
const MAX_KNOWN_FETCH = 40; // liked-but-unsampled tracks to pull in by id

export async function nextTrack(
  db: Db,
  userId: number,
  stationId: number,
  source: SongSource,
  rng: () => number = Math.random,
  nowMs: number = Date.now()
): Promise<SubsonicSong | null> {
  const station = getStation(db, userId, stationId);
  if (!station) return null;

  const feedback = listFeedback(db, stationId);
  const events: FeedbackEvent[] = feedback.map((r) => ({
    trackId: r.track_id, action: r.action, artist: r.artist, genre: r.genre, year: r.year ?? null, createdAt: r.created_at
  }));
  const scores = computeScores(events, nowMs);

  // Candidate pool: random library sample ∪ positively-rated tracks (so favorites
  // stay reachable even when the sample misses them).
  const sample = await source.getRandomSongs(POOL_SIZE);
  const byId = new Map(sample.map((s) => [s.id, s]));
  const wanted = [...scores.tracks.entries()]
    .filter(([id, t]) => t.score > 0.5 && !t.banned && !byId.has(id))
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, MAX_KNOWN_FETCH)
    .map(([id]) => id);
  const fetched = await Promise.allSettled(wanted.map((id) => source.getSong(id)));
  for (const f of fetched) if (f.status === 'fulfilled' && f.value?.id) byId.set(f.value.id, f.value);

  // History guardrails from 'served' events.
  const servedDesc = feedback.filter((r) => r.action === 'served').reverse();
  const recentIds = new Set(servedDesc.slice(0, NO_REPEAT_WINDOW).map((r) => r.track_id));
  const lastArtist = servedDesc[0]?.artist ?? null;

  const candidates: Candidate[] = [...byId.values()].map((s) => ({
    id: s.id,
    artist: s.artist ?? null,
    effectiveScore: effectiveScore({ id: s.id, artist: s.artist ?? null, genre: s.genre ?? null, year: s.year ?? null }, scores),
    banned: isBanned(s.id, scores)
  }));

  let pick = pickNext(candidates, { temperature: station.temperature, recentIds, lastArtist, rng });
  // Tiny-library fallback: if everything is inside the no-repeat window, relax it.
  if (!pick) pick = pickNext(candidates, { temperature: station.temperature, recentIds: new Set(), lastArtist: null, rng });
  if (!pick) return null;

  const song = byId.get(pick.id)!;
  recordFeedback(db, userId, stationId, {
    trackId: song.id,
    action: 'served',
    mbid: song.musicBrainzId ?? null,
    artist: song.artist ?? null,
    title: song.title ?? null,
    album: song.album ?? null,
    genre: song.genre ?? null,
    year: song.year ?? null
  });
  return song;
}
