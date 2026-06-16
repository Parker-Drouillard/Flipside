import type { Db } from './db';

export interface Station {
  id: number;
  user_id: number;
  name: string;
  temperature: number;
  active: number;
  created_at: string;
}

export type FeedbackAction = 'like' | 'dislike' | 'skip' | 'completed' | 'served';

export interface FeedbackInput {
  trackId: string;
  action: FeedbackAction;
  mbid: string | null;
  artist: string | null;
  title: string | null;
  album: string | null;
  genre: string | null;
  year: number | null;
}

export interface FeedbackRow {
  id: number;
  station_id: number;
  user_id: number;
  track_id: string;
  mbid: string | null;
  artist: string | null;
  title: string | null;
  album: string | null;
  genre: string | null;
  year: number | null;
  action: FeedbackAction;
  created_at: string;
}

const clampTemp = (t: number) => Math.min(2, Math.max(0.05, t));

export function createStation(db: Db, userId: number, name: string): number {
  const r = db.prepare('INSERT INTO stations (user_id, name) VALUES (?, ?)').run(userId, name);
  return Number(r.lastInsertRowid);
}

export function listStations(db: Db, userId: number): Station[] {
  return db
    .prepare('SELECT * FROM stations WHERE user_id = ? AND active = 1 ORDER BY created_at DESC, id DESC')
    .all(userId) as Station[];
}

export function getStation(db: Db, userId: number, id: number): Station | undefined {
  return db
    .prepare('SELECT * FROM stations WHERE id = ? AND user_id = ? AND active = 1')
    .get(id, userId) as Station | undefined;
}

export function updateStation(
  db: Db, userId: number, id: number,
  patch: { name?: string; temperature?: number }
): void {
  const st = getStation(db, userId, id);
  if (!st) return;
  db.prepare('UPDATE stations SET name = ?, temperature = ? WHERE id = ?').run(
    patch.name ?? st.name,
    patch.temperature != null ? clampTemp(patch.temperature) : st.temperature,
    id
  );
}

export function deleteStation(db: Db, userId: number, id: number): void {
  db.prepare('DELETE FROM stations WHERE id = ? AND user_id = ?').run(id, userId);
}

export function recordFeedback(db: Db, userId: number, stationId: number, f: FeedbackInput): void {
  if (!getStation(db, userId, stationId)) throw new Error('station not found');
  db.prepare(
    `INSERT INTO station_feedback (station_id, user_id, track_id, mbid, artist, title, album, genre, action, year)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(stationId, userId, f.trackId, f.mbid, f.artist, f.title, f.album, f.genre, f.action, f.year ?? null);
}

export function listFeedback(db: Db, stationId: number): FeedbackRow[] {
  return db
    .prepare('SELECT * FROM station_feedback WHERE station_id = ? ORDER BY created_at, id')
    .all(stationId) as FeedbackRow[];
}

/** Deletes the user's most recent matching vote row; returns true if one was removed. */
export function retractFeedback(db: Db, userId: number, stationId: number, trackId: string, action: 'like' | 'dislike'): boolean {
  if (!getStation(db, userId, stationId)) throw new Error('station not found');
  const r = db.prepare(
    `DELETE FROM station_feedback WHERE id = (
       SELECT id FROM station_feedback
       WHERE station_id = ? AND user_id = ? AND track_id = ? AND action = ?
       ORDER BY id DESC LIMIT 1)`
  ).run(stationId, userId, trackId, action);
  return r.changes > 0;
}

export interface VoteRow {
  track_id: string;
  artist: string | null;
  title: string | null;
  album: string | null;
  likes: number;
  dislikes: number;
}

export function stationVotes(db: Db, userId: number, stationId: number): VoteRow[] {
  if (!getStation(db, userId, stationId)) throw new Error('station not found');
  return db.prepare(
    `SELECT
       track_id,
       MAX(artist) AS artist,
       MAX(title)  AS title,
       MAX(album)  AS album,
       SUM(action = 'like')    AS likes,
       SUM(action = 'dislike') AS dislikes
     FROM station_feedback
     WHERE station_id = ? AND user_id = ? AND action IN ('like','dislike')
     GROUP BY track_id
     HAVING likes + dislikes > 0
     ORDER BY likes DESC, dislikes ASC, title`
  ).all(stationId, userId) as VoteRow[];
}
