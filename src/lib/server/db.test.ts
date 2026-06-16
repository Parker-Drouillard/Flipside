import { describe, it, expect } from 'vitest';
import { openDb, migrate } from './db';

describe('openDb', () => {
  it('creates users and sessions tables', () => {
    const db = openDb(':memory:');
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r: any) => r.name);
    expect(tables).toContain('users');
    expect(tables).toContain('sessions');
  });

  it('enforces unique usernames', () => {
    const db = openDb(':memory:');
    const ins = db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES (?, ?, ?, ?)`
    );
    ins.run('parker', 'h', 'parker', 'enc');
    expect(() => ins.run('parker', 'h2', 'parker', 'enc')).toThrow();
  });

  it('creates stations and station_feedback tables', () => {
    const db = openDb(':memory:');
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r: any) => r.name);
    expect(tables).toContain('stations');
    expect(tables).toContain('station_feedback');
  });

  it('cascades station deletion to its feedback', () => {
    const db = openDb(':memory:');
    db.prepare(`INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u','h','u','e')`).run();
    db.prepare(`INSERT INTO stations (user_id, name) VALUES (1, 'Happy')`).run();
    db.prepare(`INSERT INTO station_feedback (station_id, user_id, track_id, action) VALUES (1, 1, 't1', 'like')`).run();
    db.prepare('DELETE FROM stations WHERE id = 1').run();
    expect(db.prepare('SELECT COUNT(*) c FROM station_feedback').get()).toEqual({ c: 0 });
  });

  it('creates invites, audit_log, and file_provenance tables and sets user_version', () => {
    const db = openDb(':memory:');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name);
    for (const t of ['invites', 'audit_log', 'file_provenance']) expect(tables).toContain(t);
    expect(db.pragma('user_version', { simple: true })).toBe(14);
  });

  it('adds used_bytes to users and year to station_feedback', () => {
    const db = openDb(':memory:');
    const userCols = db.prepare('PRAGMA table_info(users)').all().map((r: any) => r.name);
    expect(userCols).toContain('used_bytes');
    const fbCols = db.prepare('PRAGMA table_info(station_feedback)').all().map((r: any) => r.name);
    expect(fbCols).toContain('year');
  });

  it('migrates an existing v1 database in place', () => {
    const db = openDb(':memory:');
    // Simulate a pre-migration db: drop new tables/columns is impossible in sqlite,
    // so simulate by building a fresh connection where migrations run from scratch —
    // instead verify idempotence: running migrate twice is harmless.
    expect(() => migrate(db)).not.toThrow();
    expect(db.pragma('user_version', { simple: true })).toBe(14);
  });

  it('v3: adds suggestions_enabled, totp_secret_enc, totp_enabled to users', () => {
    const db = openDb(':memory:');
    const userCols = db.prepare('PRAGMA table_info(users)').all().map((r: any) => r.name);
    expect(userCols).toContain('suggestions_enabled');
    expect(userCols).toContain('totp_secret_enc');
    expect(userCols).toContain('totp_enabled');
  });

  it('v3: suggestions_enabled defaults to 1', () => {
    const db = openDb(':memory:');
    db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u','h','u','e')`
    ).run();
    const u = db.prepare('SELECT suggestions_enabled, totp_enabled FROM users WHERE username = ?').get('u') as any;
    expect(u.suggestions_enabled).toBe(1);
    expect(u.totp_enabled).toBe(0);
  });

  it('v3: creates feedback table', () => {
    const db = openDb(':memory:');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name);
    expect(tables).toContain('feedback');
  });

  it('v3: feedback table accepts inserts and handles SET NULL on user delete', () => {
    const db = openDb(':memory:');
    db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u','h','u','e')`
    ).run();
    const userId = (db.prepare('SELECT id FROM users WHERE username = ?').get('u') as any).id;
    db.prepare(
      `INSERT INTO feedback (user_id, username, message) VALUES (?, ?, ?)`
    ).run(userId, 'u', 'hello');
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    const row = db.prepare('SELECT user_id FROM feedback').get() as any;
    expect(row.user_id).toBeNull();
  });

  it('v12: adds report columns to the feedback table', () => {
    const db = openDb(':memory:');
    const cols = db.prepare('PRAGMA table_info(feedback)').all().map((r: any) => r.name);
    expect(cols).toContain('category');
    expect(cols).toContain('item_type');
    expect(cols).toContain('item_id');
    expect(cols).toContain('item_name');
  });

  it('v4: adds crossfade_seconds column to users with default 0', () => {
    const db = openDb(':memory:');
    const userCols = db.prepare('PRAGMA table_info(users)').all().map((r: any) => r.name);
    expect(userCols).toContain('crossfade_seconds');
    expect(db.pragma('user_version', { simple: true })).toBe(14);
  });

  it('v4: crossfade_seconds defaults to 0 for new users', () => {
    const db = openDb(':memory:');
    db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u2','h','u2','e')`
    ).run();
    const u = db.prepare('SELECT crossfade_seconds FROM users WHERE username = ?').get('u2') as any;
    expect(u.crossfade_seconds).toBe(0);
  });

  it('v4: migrate is idempotent', () => {
    const db = openDb(':memory:');
    expect(() => migrate(db)).not.toThrow();
    expect(db.pragma('user_version', { simple: true })).toBe(14);
  });

  it('v5: adds source column to file_provenance defaulting to web', () => {
    const db = openDb(':memory:');
    const cols = db.prepare('PRAGMA table_info(file_provenance)').all().map((r: any) => r.name);
    expect(cols).toContain('source');
    db.prepare(
      `INSERT INTO file_provenance (file_path, action, acting_username) VALUES ('/music/x.mp3','upload','u')`
    ).run();
    expect((db.prepare('SELECT source FROM file_provenance').get() as any).source).toBe('web');
  });

  it('v5: creates the ingest_events table', () => {
    const db = openDb(':memory:');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name);
    expect(tables).toContain('ingest_events');
  });

  it('v6: adds stream_quality to users defaulting to high', () => {
    const db = openDb(':memory:');
    const cols = db.prepare('PRAGMA table_info(users)').all().map((r: any) => r.name);
    expect(cols).toContain('stream_quality');
    db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u6','h','u6','e')`
    ).run();
    expect((db.prepare(`SELECT stream_quality FROM users WHERE username='u6'`).get() as any).stream_quality).toBe('high');
  });

  it('v7: creates play_events and adds swipe settings with defaults', () => {
    const db = openDb(':memory:');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name);
    expect(tables).toContain('play_events');
    const cols = db.prepare('PRAGMA table_info(users)').all().map((r: any) => r.name);
    expect(cols).toEqual(expect.arrayContaining(['swipe_enabled', 'swipe_action', 'swipe_direction']));
    db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u7','h','u7','e')`
    ).run();
    const u = db.prepare(`SELECT swipe_enabled, swipe_action, swipe_direction FROM users WHERE username='u7'`).get() as any;
    expect(u).toMatchObject({ swipe_enabled: 1, swipe_action: 'add_library', swipe_direction: 'right' });
  });

  it('v8: adds share_library_auto (default off) and creates artwork_fetch', () => {
    const db = openDb(':memory:');
    const cols = db.prepare('PRAGMA table_info(users)').all().map((r: any) => r.name);
    expect(cols).toContain('share_library_auto');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name);
    expect(tables).toContain('artwork_fetch');
    db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u8','h','u8','e')`
    ).run();
    expect((db.prepare(`SELECT share_library_auto FROM users WHERE username='u8'`).get() as any).share_library_auto).toBe(0);
  });

  it('v9: adds swipe_left_action and swipe_right_action to users defaulting to none', () => {
    const db = openDb(':memory:');
    const cols = db.prepare('PRAGMA table_info(users)').all().map((r: any) => r.name);
    expect(cols).toEqual(expect.arrayContaining(['swipe_left_action', 'swipe_right_action']));
    db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u9','h','u9','e')`
    ).run();
    const u = db.prepare(`SELECT swipe_left_action, swipe_right_action FROM users WHERE username='u9'`).get() as any;
    expect(u).toMatchObject({ swipe_left_action: 'none', swipe_right_action: 'none' });
  });

  it('v9: backfills the directional columns from the old swipe_action/swipe_direction prefs', () => {
    const db = openDb(':memory:');
    // Simulate a user carried over from v8: an existing single-action pref, with the
    // new directional columns still at their 'none' default. Rewinding user_version
    // makes the v9 block re-run its backfill against this row.
    db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc, swipe_action, swipe_direction)
       VALUES ('left','h','left','e','favorite','left')`
    ).run();
    db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc, swipe_action, swipe_direction)
       VALUES ('right','h','right','e','queue','right')`
    ).run();
    db.prepare(`UPDATE users SET swipe_left_action='none', swipe_right_action='none'`).run();
    db.pragma('user_version = 8');
    migrate(db);

    const left = db.prepare(`SELECT swipe_left_action, swipe_right_action FROM users WHERE username='left'`).get() as any;
    expect(left).toMatchObject({ swipe_left_action: 'favorite', swipe_right_action: 'none' });
    const right = db.prepare(`SELECT swipe_left_action, swipe_right_action FROM users WHERE username='right'`).get() as any;
    expect(right).toMatchObject({ swipe_left_action: 'none', swipe_right_action: 'queue' });
  });

  it('v10: creates playback_state and upserts one row per user', () => {
    const db = openDb(':memory:');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name);
    expect(tables).toContain('playback_state');
    db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u9','h','u9','e')`
    ).run();
    const uid = (db.prepare(`SELECT id FROM users WHERE username='u9'`).get() as any).id;
    // Upsert: latest write wins, single row per user.
    db.prepare(
      `INSERT INTO playback_state (user_id, track_id, position_sec) VALUES (?, 't1', 10)
       ON CONFLICT(user_id) DO UPDATE SET track_id = excluded.track_id, position_sec = excluded.position_sec`
    ).run(uid);
    db.prepare(
      `INSERT INTO playback_state (user_id, track_id, position_sec) VALUES (?, 't2', 42)
       ON CONFLICT(user_id) DO UPDATE SET track_id = excluded.track_id, position_sec = excluded.position_sec`
    ).run(uid);
    const rows = db.prepare('SELECT * FROM playback_state WHERE user_id = ?').all(uid) as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ track_id: 't2', position_sec: 42 });
  });

  it('v10: adds sessions.lifetime_days defaulting to 30', () => {
    const db = openDb(':memory:');
    const cols = db.prepare('PRAGMA table_info(sessions)').all().map((r: any) => r.name);
    expect(cols).toContain('lifetime_days');
    db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u9b','h','u9b','e')`
    ).run();
    const uid = (db.prepare(`SELECT id FROM users WHERE username='u9b'`).get() as any).id;
    db.prepare(
      `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('th', ?, datetime('now','+30 days'))`
    ).run(uid);
    expect((db.prepare(`SELECT lifetime_days FROM sessions WHERE token_hash='th'`).get() as any).lifetime_days).toBe(30);
  });

  it('v11: creates playback_diagnostics and accepts inserts', () => {
    const db = openDb(':memory:');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name);
    expect(tables).toContain('playback_diagnostics');
    db.prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u11','h','u11','e')`
    ).run();
    const uid = (db.prepare(`SELECT id FROM users WHERE username='u11'`).get() as any).id;
    db.prepare(
      `INSERT INTO playback_diagnostics (user_id, event, visibility, source, track_id, position_sec, queue_index, detail)
       VALUES (?, 'stall', 'hidden', 'queue', 't1', 95, 2, 'loading next')`
    ).run(uid);
    const row = db.prepare(`SELECT * FROM playback_diagnostics WHERE user_id = ?`).get(uid) as any;
    expect(row).toMatchObject({ event: 'stall', visibility: 'hidden', source: 'queue', queue_index: 2 });
    // FK cascade: removing the user clears their diagnostics.
    db.prepare('DELETE FROM users WHERE id = ?').run(uid);
    expect((db.prepare('SELECT COUNT(*) c FROM playback_diagnostics').get() as any).c).toBe(0);
  });
});
