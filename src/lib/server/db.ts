import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Db = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  quota_bytes INTEGER NOT NULL DEFAULT 53687091200,
  nav_user TEXT NOT NULL,
  nav_password_enc TEXT NOT NULL,
  library_path TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  disabled_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS stations (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  temperature REAL NOT NULL DEFAULT 0.35,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS station_feedback (
  id INTEGER PRIMARY KEY,
  station_id INTEGER NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL,
  mbid TEXT,
  artist TEXT,
  title TEXT,
  album TEXT,
  genre TEXT,
  action TEXT NOT NULL CHECK (action IN ('like','dislike','skip','completed','served')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_feedback_station ON station_feedback(station_id, created_at);
`;

const MIGRATION_V2 = `
CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_by_username TEXT,
  used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS file_provenance (
  id INTEGER PRIMARY KEY,
  file_path TEXT NOT NULL,
  mbid TEXT,
  artist TEXT,
  title TEXT,
  album TEXT,
  action TEXT NOT NULL CHECK (action IN ('upload','share','claim','admin_remove')),
  acting_username TEXT NOT NULL,
  source_path TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_provenance_path ON file_provenance(file_path);
`;

const MIGRATION_V3 = `
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  username TEXT NOT NULL,
  message TEXT NOT NULL,
  page TEXT,
  screenshot_path TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

function hasColumn(db: Db, table: string, col: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).some((r) => r.name === col);
}

export function migrate(db: Db): void {
  const v = db.pragma('user_version', { simple: true }) as number;
  if (v < 1) db.exec(SCHEMA); // v1 baseline (all CREATE IF NOT EXISTS — safe on pre-versioning dbs)
  if (v < 2) {
    db.exec(MIGRATION_V2);
    if (!hasColumn(db, 'users', 'used_bytes'))
      db.exec('ALTER TABLE users ADD COLUMN used_bytes INTEGER NOT NULL DEFAULT 0');
    if (!hasColumn(db, 'station_feedback', 'year'))
      db.exec('ALTER TABLE station_feedback ADD COLUMN year INTEGER');
  }
  if (v < 3) {
    // v3: suggestions setting, TOTP columns, and feedback table
    if (!hasColumn(db, 'users', 'suggestions_enabled'))
      db.exec('ALTER TABLE users ADD COLUMN suggestions_enabled INTEGER NOT NULL DEFAULT 1');
    if (!hasColumn(db, 'users', 'totp_secret_enc'))
      db.exec('ALTER TABLE users ADD COLUMN totp_secret_enc TEXT');
    if (!hasColumn(db, 'users', 'totp_enabled'))
      db.exec('ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0');
    db.exec(MIGRATION_V3);
  }
  if (v < 4) {
    // v4: per-user crossfade setting (0 = hard cut, matches existing behaviour exactly)
    if (!hasColumn(db, 'users', 'crossfade_seconds'))
      db.exec('ALTER TABLE users ADD COLUMN crossfade_seconds INTEGER NOT NULL DEFAULT 0');
  }
  if (v < 5) {
    // v5: CD-ingest provenance. Tag the origin of each provenance row ('web' for
    // manual uploads, 'cd' for machine-ingested discs) without disturbing the
    // existing action CHECK constraint, and record album-level ingest audit data.
    if (!hasColumn(db, 'file_provenance', 'source'))
      db.exec(`ALTER TABLE file_provenance ADD COLUMN source TEXT NOT NULL DEFAULT 'web'`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ingest_events (
        id INTEGER PRIMARY KEY,
        source TEXT NOT NULL DEFAULT 'cd',
        operator TEXT,
        artist TEXT,
        album TEXT,
        musicbrainz_album_id TEXT,
        accuraterip TEXT,
        drive TEXT,
        track_count INTEGER NOT NULL DEFAULT 0,
        ingested_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }
  if (v < 6) {
    // v6: per-user streaming-fidelity tier. 'high' (≈320k mp3) is a sane default
    // that spares mobile data; users opt into 'lossless' or down to 'saver'.
    if (!hasColumn(db, 'users', 'stream_quality'))
      db.exec(`ALTER TABLE users ADD COLUMN stream_quality TEXT NOT NULL DEFAULT 'high'`);
  }
  if (v < 7) {
    // v7: Wrapped play-event log (all playback, not just stations) + swipe-gesture
    // settings. Bundled so the migration version stays monotonic across features.
    db.exec(`
      CREATE TABLE IF NOT EXISTS play_events (
        id INTEGER PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        track_id TEXT NOT NULL,
        mbid TEXT,
        artist TEXT,
        title TEXT,
        album TEXT,
        genre TEXT,
        year INTEGER,
        duration_sec INTEGER,
        source TEXT,
        context_id TEXT,
        played_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_play_events_user ON play_events(user_id, played_at);
    `);
    if (!hasColumn(db, 'users', 'swipe_enabled'))
      db.exec(`ALTER TABLE users ADD COLUMN swipe_enabled INTEGER NOT NULL DEFAULT 1`);
    if (!hasColumn(db, 'users', 'swipe_action'))
      db.exec(`ALTER TABLE users ADD COLUMN swipe_action TEXT NOT NULL DEFAULT 'add_library'`);
    if (!hasColumn(db, 'users', 'swipe_direction'))
      db.exec(`ALTER TABLE users ADD COLUMN swipe_direction TEXT NOT NULL DEFAULT 'right'`);
  }
  if (v < 8) {
    // v8: continuous library auto-share (off by default — opt-in toggle that keeps
    // the whole library shared, including future uploads/claims) + a record of
    // which album folders we've already fetched external cover art for, so the
    // cover-fetch job never re-queries MusicBrainz/Last.fm for the same album.
    if (!hasColumn(db, 'users', 'share_library_auto'))
      db.exec('ALTER TABLE users ADD COLUMN share_library_auto INTEGER NOT NULL DEFAULT 0');
    db.exec(`
      CREATE TABLE IF NOT EXISTS artwork_fetch (
        album_key TEXT PRIMARY KEY,
        source TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }
  if (v < 9) {
    // v9: per-direction swipe actions. The old single swipe_action/swipe_direction
    // pair only let one direction do one thing; these let each direction run its
    // own action (or nothing). Allowed values: none | add_library | favorite | queue.
    // The old columns are kept for safety; the directional ones are authoritative.
    if (!hasColumn(db, 'users', 'swipe_left_action'))
      db.exec(`ALTER TABLE users ADD COLUMN swipe_left_action TEXT NOT NULL DEFAULT 'none'`);
    if (!hasColumn(db, 'users', 'swipe_right_action'))
      db.exec(`ALTER TABLE users ADD COLUMN swipe_right_action TEXT NOT NULL DEFAULT 'none'`);
    // Backfill: move each user's old single action onto the direction it was bound
    // to, leaving the opposite direction as 'none'. Only fill rows still untouched
    // (both columns 'none') so we never clobber a value set after this migration.
    db.prepare(
      `UPDATE users SET swipe_left_action = swipe_action
       WHERE swipe_direction = 'left' AND swipe_left_action = 'none' AND swipe_right_action = 'none'`
    ).run();
    db.prepare(
      `UPDATE users SET swipe_right_action = swipe_action
       WHERE swipe_direction = 'right' AND swipe_left_action = 'none' AND swipe_right_action = 'none'`
    ).run();
  }
  if (v < 10) {
    // v10: session/playback features bundled into one monotonic block.
    //  - playback_state: one row per user mirroring the player's current track +
    //    position + (optional) queue, so "continue listening" can resume on a
    //    different device. Latest write wins (upsert keyed on user_id).
    //  - sessions.lifetime_days: the chosen lifetime for each login (30 for
    //    "remember me", 1 otherwise), so rolling renewal can slide expires_at
    //    forward by the SAME lifetime instead of assuming a fixed 30 days.
    db.exec(`
      CREATE TABLE IF NOT EXISTS playback_state (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        track_id TEXT,
        position_sec INTEGER,
        queue_json TEXT,
        context TEXT,
        device TEXT,
        session_id INTEGER,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    if (!hasColumn(db, 'sessions', 'lifetime_days'))
      db.exec('ALTER TABLE sessions ADD COLUMN lifetime_days INTEGER NOT NULL DEFAULT 30');
  }
  if (v < 11) {
    // v11: playback_diagnostics — low-volume, anomaly-only telemetry from the
    // client player so issues we can't reproduce (e.g. "playback pauses after
    // two songs while the device is locked") surface as data. The client beacons
    // a row only on a notable event (stall / play-rejected / breaker / fetch-fail)
    // tagged with document.visibilityState (was the page backgrounded/locked),
    // the play source, track id, position and queue index.
    db.exec(`
      CREATE TABLE IF NOT EXISTS playback_diagnostics (
        id INTEGER PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        event TEXT NOT NULL,
        visibility TEXT,
        source TEXT,
        track_id TEXT,
        position_sec INTEGER,
        queue_index INTEGER,
        detail TEXT,
        user_agent TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_playback_diag_created ON playback_diagnostics(created_at);
      CREATE INDEX IF NOT EXISTS idx_playback_diag_event ON playback_diagnostics(event, created_at);
    `);
  }
  if (v < 12) {
    // v12: "Report a problem" on albums/songs folds into the feedback table —
    // ordinary feedback leaves these NULL; a report sets the category and the
    // album/song it concerns so the admin feedback view can distinguish them.
    if (!hasColumn(db, 'feedback', 'category'))
      db.exec(`ALTER TABLE feedback ADD COLUMN category TEXT`);
    if (!hasColumn(db, 'feedback', 'item_type'))
      db.exec(`ALTER TABLE feedback ADD COLUMN item_type TEXT`);
    if (!hasColumn(db, 'feedback', 'item_id'))
      db.exec(`ALTER TABLE feedback ADD COLUMN item_id TEXT`);
    if (!hasColumn(db, 'feedback', 'item_name'))
      db.exec(`ALTER TABLE feedback ADD COLUMN item_name TEXT`);
  }
  if (v < 13) {
    // v13: path-based shared-pool membership index. One row per Navidrome album
    // that has at least one track under shared/. is_cd=1 when a shared track of
    // that album has a source='cd' provenance row. Rebuilt by the ingest sweep
    // and the admin backfill; read by the pool browse. Safe to drop & rebuild.
    db.exec(`
      CREATE TABLE IF NOT EXISTS pool_album (
        nd_album_id  TEXT PRIMARY KEY,
        is_cd        INTEGER NOT NULL DEFAULT 0,
        refreshed_at TEXT NOT NULL
      );
    `);
  }
  if (v < 14) {
    // v14: per-album uploader attribution (distinct acting_usernames of the
    // album's shared tracks), so the Shared Pool's contributor chips resolve by
    // file path instead of by fuzzy artist|album tag matching. Clear the index
    // so the next rebuild repopulates the new column (pool_album is a derived
    // cache — safe to drop & rebuild).
    if (!hasColumn(db, 'pool_album', 'uploaders_json'))
      db.exec(`ALTER TABLE pool_album ADD COLUMN uploaders_json TEXT NOT NULL DEFAULT '[]'`);
    db.exec('DELETE FROM pool_album');
  }
  db.pragma('user_version = 14');
}

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // Blue-green deploys briefly run two instances against this one DB file. WAL
  // allows concurrent readers + a single writer; busy_timeout makes a writer wait
  // (instead of throwing SQLITE_BUSY) if the other instance holds the write lock.
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

let singleton: Db | null = null;

/** App-wide handle; path from DATABASE_PATH env. Tests use openDb(':memory:') directly. */
export function getDb(): Db {
  if (!singleton) singleton = openDb(process.env.DATABASE_PATH ?? './data/companion.db');
  return singleton;
}
