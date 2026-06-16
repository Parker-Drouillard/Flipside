import type { Db } from './db';
import type { SubsonicSong } from './subsonic';

/**
 * Append a play to the Wrapped groundwork log. Captures every listen (not just
 * station mode, which has its own station_feedback). Best-effort: callers fire
 * this and don't block playback on it.
 */
export function recordPlay(db: Db, userId: number, song: SubsonicSong, source: string | undefined): void {
  db.prepare(
    `INSERT INTO play_events
       (user_id, track_id, mbid, artist, title, album, genre, year, duration_sec, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    userId,
    song.id,
    song.musicBrainzId ?? null,
    song.artist ?? null,
    song.title ?? null,
    song.album ?? null,
    song.genre ?? null,
    song.year ?? null,
    song.duration ?? null,
    source ?? null
  );
}
