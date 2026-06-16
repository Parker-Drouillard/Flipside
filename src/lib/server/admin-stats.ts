import type { Db } from './db';

export interface DayCount {
  day: string;
  count: number;
}
export interface SourceCount {
  source: string;
  count: number;
}
export interface TopUser {
  username: string;
  plays: number;
}
export interface StorageRow {
  username: string;
  usedBytes: number;
  quotaBytes: number;
  pct: number;
}
export interface DiagEventCount {
  event: string;
  count: number;
  /** How many of these happened while the page was backgrounded/locked. */
  hidden: number;
}
export interface DiagRow {
  event: string;
  visibility: string | null;
  source: string | null;
  detail: string | null;
  username: string | null;
  createdAt: string;
}
export interface AdminStats {
  /** Distinct users with a play_event in the last 5 minutes. */
  activeListenersNow: number;
  /** Sessions whose expiry is still in the future. */
  sessionsActive: number;
  /** Active sessions seen in the last 15 minutes. */
  devicesOnline: number;
  /** Sessions created today (session creation ≈ login). */
  loginsToday: number;
  /**
   * Active sessions belonging to a user who has played a track in the last
   * 5 minutes. APPROXIMATION: play_events has no session_id, so a user with
   * multiple active sessions counts every one of them as "streaming".
   */
  devicesStreaming: number;
  devicesStreamingApprox: true;
  plays24h: number;
  activeUsers24h: number;
  /** Last 14 days, zero-filled, oldest → newest. */
  playsByDay: DayCount[];
  sourceBreakdown7d: SourceCount[];
  topUsers7d: TopUser[];
  totalUsers: number;
  /** Users without a disabled_at timestamp. */
  activeUsersCount: number;
  storage: {
    perUser: StorageRow[];
    totalUsedBytes: number;
    totalQuotaBytes: number;
    pct: number;
  };
  /** Anomaly-only client playback telemetry (see playback_diagnostics). */
  playbackDiagnostics: {
    /** Per-event counts over the last 7 days, with how many were while hidden. */
    byEvent7d: DiagEventCount[];
    /** Most recent events (last 20) for spot-checking. */
    recent: DiagRow[];
  };
}

function pct(used: number, quota: number): number {
  if (quota <= 0) return 0;
  return Math.min(100, Math.round((used / quota) * 100));
}

/** Zero-fill a date→count map across the last `days` calendar days (UTC). */
function zeroFillDays(rows: Array<{ day: string; count: number }>, days: number): DayCount[] {
  const byDay = new Map(rows.map((r) => [r.day, r.count]));
  const out: DayCount[] = [];
  const today = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() - i);
    const key = d.toISOString().slice(0, 10);
    out.push({ day: key, count: byDay.get(key) ?? 0 });
  }
  return out;
}

const one = (db: Db, sql: string): number =>
  ((db.prepare(sql).get() as { n: number } | undefined)?.n ?? 0) as number;

/**
 * Read-only aggregations for the admin dashboard. All time windows use SQLite's
 * datetime('now', ...) so they are evaluated relative to the DB's UTC clock,
 * matching how rows are written (DEFAULT (datetime('now'))).
 */
export function getAdminStats(db: Db): AdminStats {
  const activeListenersNow = one(
    db,
    `SELECT COUNT(DISTINCT user_id) AS n FROM play_events
       WHERE played_at > datetime('now','-5 minutes')`
  );

  const sessionsActive = one(
    db,
    `SELECT COUNT(*) AS n FROM sessions WHERE expires_at > datetime('now')`
  );

  const devicesOnline = one(
    db,
    `SELECT COUNT(*) AS n FROM sessions
       WHERE expires_at > datetime('now')
         AND last_seen_at > datetime('now','-15 minutes')`
  );

  const loginsToday = one(
    db,
    `SELECT COUNT(*) AS n FROM sessions WHERE date(created_at) = date('now')`
  );

  // APPROXIMATION: no session_id on play_events. Count active sessions whose
  // user has played within 5 min.
  const devicesStreaming = one(
    db,
    `SELECT COUNT(*) AS n FROM sessions s
       WHERE s.expires_at > datetime('now')
         AND s.user_id IN (
           SELECT DISTINCT user_id FROM play_events
             WHERE played_at > datetime('now','-5 minutes')
         )`
  );

  const plays24h = one(
    db,
    `SELECT COUNT(*) AS n FROM play_events WHERE played_at > datetime('now','-1 day')`
  );

  const activeUsers24h = one(
    db,
    `SELECT COUNT(DISTINCT user_id) AS n FROM play_events
       WHERE played_at > datetime('now','-1 day')`
  );

  const playsByDayRows = db
    .prepare(
      `SELECT date(played_at) AS day, COUNT(*) AS count FROM play_events
         WHERE played_at > datetime('now','-14 days')
         GROUP BY date(played_at)`
    )
    .all() as Array<{ day: string; count: number }>;
  const playsByDay = zeroFillDays(playsByDayRows, 14);

  const sourceBreakdown7d = db
    .prepare(
      `SELECT COALESCE(source, 'unknown') AS source, COUNT(*) AS count FROM play_events
         WHERE played_at > datetime('now','-7 days')
         GROUP BY COALESCE(source, 'unknown')
         ORDER BY count DESC`
    )
    .all() as SourceCount[];

  const topUsers7d = db
    .prepare(
      `SELECT u.username AS username, COUNT(*) AS plays
         FROM play_events p JOIN users u ON u.id = p.user_id
         WHERE p.played_at > datetime('now','-7 days')
         GROUP BY p.user_id
         ORDER BY plays DESC, u.username ASC
         LIMIT 10`
    )
    .all() as TopUser[];

  const totalUsers = one(db, `SELECT COUNT(*) AS n FROM users`);
  const activeUsersCount = one(
    db,
    `SELECT COUNT(*) AS n FROM users WHERE disabled_at IS NULL`
  );

  const storageRows = db
    .prepare(
      `SELECT username, used_bytes AS usedBytes, quota_bytes AS quotaBytes
         FROM users ORDER BY used_bytes DESC, username ASC`
    )
    .all() as Array<{ username: string; usedBytes: number; quotaBytes: number }>;
  const perUser: StorageRow[] = storageRows.map((r) => ({
    username: r.username,
    usedBytes: r.usedBytes,
    quotaBytes: r.quotaBytes,
    pct: pct(r.usedBytes, r.quotaBytes)
  }));
  const totalUsedBytes = perUser.reduce((s, r) => s + r.usedBytes, 0);
  const totalQuotaBytes = perUser.reduce((s, r) => s + r.quotaBytes, 0);

  const diagByEvent7d = db
    .prepare(
      `SELECT event,
              COUNT(*) AS count,
              SUM(CASE WHEN visibility = 'hidden' THEN 1 ELSE 0 END) AS hidden
         FROM playback_diagnostics
         WHERE created_at > datetime('now','-7 days')
         GROUP BY event
         ORDER BY count DESC`
    )
    .all() as DiagEventCount[];

  const diagRecent = db
    .prepare(
      `SELECT d.event AS event, d.visibility AS visibility, d.source AS source,
              d.detail AS detail, u.username AS username, d.created_at AS createdAt
         FROM playback_diagnostics d
         LEFT JOIN users u ON u.id = d.user_id
         ORDER BY d.id DESC
         LIMIT 20`
    )
    .all() as DiagRow[];

  return {
    activeListenersNow,
    sessionsActive,
    devicesOnline,
    loginsToday,
    devicesStreaming,
    devicesStreamingApprox: true,
    plays24h,
    activeUsers24h,
    playsByDay,
    sourceBreakdown7d,
    topUsers7d,
    totalUsers,
    activeUsersCount,
    storage: {
      perUser,
      totalUsedBytes,
      totalQuotaBytes,
      pct: pct(totalUsedBytes, totalQuotaBytes)
    },
    playbackDiagnostics: {
      byEvent7d: diagByEvent7d.map((r) => ({ event: r.event, count: r.count, hidden: r.hidden ?? 0 })),
      recent: diagRecent
    }
  };
}
