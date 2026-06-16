import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from './db';
import { getAdminStats } from './admin-stats';

function addUser(
  db: Db,
  username: string,
  opts: { role?: string; used?: number; quota?: number; disabled?: boolean } = {}
): number {
  const info = db
    .prepare(
      `INSERT INTO users (username, password_hash, nav_user, nav_password_enc, role, used_bytes, quota_bytes, disabled_at)
       VALUES (?, 'h', ?, 'e', ?, ?, ?, ?)`
    )
    .run(
      username,
      username,
      opts.role ?? 'member',
      opts.used ?? 0,
      opts.quota ?? 100,
      opts.disabled ? '2020-01-01 00:00:00' : null
    );
  return info.lastInsertRowid as number;
}

/** Insert a session with created/last_seen/expires expressed as a sqlite modifier. */
function addSession(
  db: Db,
  userId: number,
  opts: { created?: string; lastSeen?: string; expires?: string } = {}
): void {
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, device, created_at, last_seen_at, expires_at)
     VALUES (?, ?, 'UA', datetime('now', ?), datetime('now', ?), datetime('now', ?))`
  ).run(
    `tok-${userId}-${Math.random()}`,
    userId,
    opts.created ?? '0 seconds',
    opts.lastSeen ?? '0 seconds',
    opts.expires ?? '+1 day'
  );
}

function addPlay(db: Db, userId: number, opts: { at?: string; source?: string } = {}): void {
  db.prepare(
    `INSERT INTO play_events (user_id, track_id, source, played_at)
     VALUES (?, 't', ?, datetime('now', ?))`
  ).run(userId, opts.source ?? 'station', opts.at ?? '0 seconds');
}

describe('getAdminStats', () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(':memory:');
  });

  it('returns zeroed stats for an empty database', () => {
    const s = getAdminStats(db);
    expect(s.activeListenersNow).toBe(0);
    expect(s.sessionsActive).toBe(0);
    expect(s.devicesOnline).toBe(0);
    expect(s.plays24h).toBe(0);
    expect(s.totalUsers).toBe(0);
    expect(s.playsByDay).toHaveLength(14);
    expect(s.playsByDay.every((d) => d.count === 0)).toBe(true);
    expect(s.devicesStreamingApprox).toBe(true);
  });

  it('counts active listeners (distinct users, last 5 min)', () => {
    const a = addUser(db, 'a');
    const b = addUser(db, 'b');
    addPlay(db, a, { at: '-1 minute' });
    addPlay(db, a, { at: '-2 minutes' }); // same user, still 1
    addPlay(db, b, { at: '-3 minutes' });
    addPlay(db, b, { at: '-10 minutes' }); // outside window
    expect(getAdminStats(db).activeListenersNow).toBe(2);
  });

  it('counts active vs online sessions and logins today', () => {
    const u = addUser(db, 'u');
    addSession(db, u, { expires: '+1 day', lastSeen: '-1 minute' }); // active + online
    addSession(db, u, { expires: '+1 day', lastSeen: '-30 minutes' }); // active, not online
    addSession(db, u, { expires: '-1 hour', lastSeen: '-1 minute' }); // expired
    const s = getAdminStats(db);
    expect(s.sessionsActive).toBe(2);
    expect(s.devicesOnline).toBe(1);
    expect(s.loginsToday).toBe(3); // all created now → today
  });

  it('approximates devices streaming from active sessions of recently-playing users', () => {
    const a = addUser(db, 'a');
    const b = addUser(db, 'b');
    addSession(db, a, { expires: '+1 day' });
    addSession(db, a, { expires: '+1 day' }); // two active sessions for a
    addSession(db, b, { expires: '+1 day' });
    addPlay(db, a, { at: '-1 minute' }); // only a is playing
    const s = getAdminStats(db);
    // a has 2 active sessions, both counted (approximation)
    expect(s.devicesStreaming).toBe(2);
  });

  it('counts plays and active users in 24h, excludes older', () => {
    const a = addUser(db, 'a');
    const b = addUser(db, 'b');
    addPlay(db, a, { at: '-1 hour' });
    addPlay(db, a, { at: '-2 hours' });
    addPlay(db, b, { at: '-23 hours' });
    addPlay(db, b, { at: '-30 hours' }); // outside 24h
    const s = getAdminStats(db);
    expect(s.plays24h).toBe(3);
    expect(s.activeUsers24h).toBe(2);
  });

  it('zero-fills playsByDay across 14 days', () => {
    const a = addUser(db, 'a');
    addPlay(db, a, { at: '-1 day' });
    addPlay(db, a, { at: '-1 day' });
    const s = getAdminStats(db);
    expect(s.playsByDay).toHaveLength(14);
    const total = s.playsByDay.reduce((n, d) => n + d.count, 0);
    expect(total).toBe(2);
    // ordered oldest → newest
    const days = s.playsByDay.map((d) => d.day);
    expect([...days].sort()).toEqual(days);
  });

  it('breaks down sources over 7 days', () => {
    const a = addUser(db, 'a');
    addPlay(db, a, { source: 'station', at: '-1 day' });
    addPlay(db, a, { source: 'station', at: '-2 days' });
    addPlay(db, a, { source: 'library', at: '-3 days' });
    addPlay(db, a, { source: 'station', at: '-10 days' }); // outside 7d
    const s = getAdminStats(db);
    expect(s.sourceBreakdown7d).toEqual([
      { source: 'station', count: 2 },
      { source: 'library', count: 1 }
    ]);
  });

  it('ranks top users over 7 days with username join, max 10', () => {
    const a = addUser(db, 'alice');
    const b = addUser(db, 'bob');
    addPlay(db, a, { at: '-1 day' });
    addPlay(db, a, { at: '-2 days' });
    addPlay(db, a, { at: '-3 days' });
    addPlay(db, b, { at: '-1 day' });
    const s = getAdminStats(db);
    expect(s.topUsers7d).toEqual([
      { username: 'alice', plays: 3 },
      { username: 'bob', plays: 1 }
    ]);
  });

  it('reports user counts and per-user + aggregate storage', () => {
    addUser(db, 'a', { used: 50, quota: 100 });
    addUser(db, 'b', { used: 30, quota: 60 });
    addUser(db, 'c', { used: 0, quota: 0, disabled: true });
    const s = getAdminStats(db);
    expect(s.totalUsers).toBe(3);
    expect(s.activeUsersCount).toBe(2);
    expect(s.storage.totalUsedBytes).toBe(80);
    expect(s.storage.totalQuotaBytes).toBe(160);
    expect(s.storage.pct).toBe(50);
    const a = s.storage.perUser.find((r) => r.username === 'a')!;
    expect(a).toMatchObject({ usedBytes: 50, quotaBytes: 100, pct: 50 });
    // sorted by used_bytes desc
    expect(s.storage.perUser[0].username).toBe('a');
  });

  it('aggregates playback diagnostics by event (with hidden count) and lists recent', () => {
    const db = openDb(':memory:');
    const uid = addUser(db, 'pat');
    const insDiag = (event: string, visibility: string) =>
      db
        .prepare(
          `INSERT INTO playback_diagnostics (user_id, event, visibility, source, track_id) VALUES (?, ?, ?, 'queue', 't1')`
        )
        .run(uid, event, visibility);
    insDiag('stall', 'hidden');
    insDiag('stall', 'hidden');
    insDiag('stall', 'visible');
    insDiag('play_rejected', 'hidden');

    const s = getAdminStats(db);
    const stall = s.playbackDiagnostics.byEvent7d.find((e) => e.event === 'stall')!;
    expect(stall).toMatchObject({ count: 3, hidden: 2 });
    const pr = s.playbackDiagnostics.byEvent7d.find((e) => e.event === 'play_rejected')!;
    expect(pr).toMatchObject({ count: 1, hidden: 1 });
    expect(s.playbackDiagnostics.recent.length).toBe(4);
    expect(s.playbackDiagnostics.recent[0]).toMatchObject({ username: 'pat', source: 'queue' });
  });
});
