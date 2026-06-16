import argon2 from 'argon2';
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from './db';

export interface SessionUser {
  id: number;
  username: string;
  role: 'admin' | 'member';
  navUser: string;
  navPasswordEnc: string;
}

export const SESSION_DAYS = 30;

export function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain);
}

export function verifyPassword(hash: string, plain: string): Promise<boolean> {
  return argon2.verify(hash, plain).catch(() => false);
}

export async function createUser(
  db: Db,
  u: { username: string; password: string; role: 'admin' | 'member'; navUser: string; navPasswordEnc: string }
): Promise<number> {
  const hash = await hashPassword(u.password);
  const r = db
    .prepare(
      `INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(u.username, hash, u.role, u.navUser, u.navPasswordEnc);
  return Number(r.lastInsertRowid);
}

export function getUserByUsername(db: Db, username: string) {
  // NOCASE: signup/wizard store usernames lowercased, but mobile keyboards
  // auto-capitalize login input — match case-insensitively.
  return db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE AND disabled_at IS NULL').get(username) as
    | { id: number; username: string; password_hash: string; role: 'admin' | 'member'; nav_user: string; nav_password_enc: string }
    | undefined;
}

/** SHA-256 of a session token; what we store in `sessions.token_hash`. */
export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Create a session row.
 *
 * `lifetimeDays` records how long this login chose to stay signed in:
 *   - 30 → "Remember me on this device" (the default).
 *   - 1  → unchecked; a short-lived session that expires by tomorrow.
 * Storing the lifetime lets rolling renewal (see `shouldRenew`) slide
 * `expires_at` forward by the SAME lifetime each time, rather than always
 * jumping to 30 days.
 */
export function createSession(
  db: Db,
  userId: number,
  device: string | null,
  lifetimeDays = SESSION_DAYS
): string {
  // Clamp to a sane positive integer so the inlined datetime modifier is safe.
  const days = Math.max(1, Math.floor(lifetimeDays));
  const token = randomBytes(32).toString('hex');
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, device, lifetime_days, expires_at)
     VALUES (?, ?, ?, ?, datetime('now', '+${days} days'))`
  ).run(tokenHash(token), userId, device, days);
  return token;
}

/**
 * Pure rolling-renewal decision (unit-tested in isolation).
 *
 * A session is renewed once it crosses into the back half of its lifetime —
 * i.e. when the time remaining drops below `lifetimeDays / 2`. Renewing only at
 * the midpoint keeps writes cheap (at most one renewal per half-lifetime) while
 * still keeping active sessions alive indefinitely.
 *
 * @param expiresAtMs absolute expiry time (ms epoch)
 * @param lifetimeDays the session's chosen lifetime in days
 * @param nowMs current time (ms epoch)
 */
export function shouldRenew(expiresAtMs: number, lifetimeDays: number, nowMs: number): boolean {
  const remainingMs = expiresAtMs - nowMs;
  if (remainingMs <= 0) return false; // already expired — invalid, never renew
  const halfLifetimeMs = (lifetimeDays * 24 * 3600 * 1000) / 2;
  return remainingMs < halfLifetimeMs;
}

/** Result of a session validation, including any cookie renewal the caller must apply. */
export interface SessionValidation {
  user: SessionUser;
  /** Set when rolling renewal slid `expires_at` forward — caller re-sets the cookie. */
  renewal: { maxAge: number } | null;
}

/**
 * Validate a session token, bump `last_seen_at`, and apply rolling renewal.
 * Returns the user plus (when renewed) the fresh cookie maxAge so the caller
 * (hooks.server.ts) can re-set the session cookie.
 */
export function validateSessionDetailed(db: Db, token: string): SessionValidation | null {
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.role, u.nav_user, u.nav_password_enc,
              s.id AS session_id, s.lifetime_days AS lifetime_days, s.expires_at AS expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.disabled_at IS NULL`
    )
    .get(tokenHash(token)) as any;
  if (!row) return null;

  const user: SessionUser = {
    id: row.id,
    username: row.username,
    role: row.role,
    navUser: row.nav_user,
    navPasswordEnc: row.nav_password_enc
  };

  // SQLite stores datetime() as UTC 'YYYY-MM-DD HH:MM:SS'; append 'Z' to parse as UTC.
  const lifetimeDays = (row.lifetime_days as number) || SESSION_DAYS;
  const expiresAtMs = Date.parse(String(row.expires_at).replace(' ', 'T') + 'Z');
  const nowMs = Date.now();

  let renewal: { maxAge: number } | null = null;
  if (Number.isFinite(expiresAtMs) && shouldRenew(expiresAtMs, lifetimeDays, nowMs)) {
    // Crossed the midpoint — slide the expiry forward by a full lifetime and
    // signal the caller to re-set the cookie with a fresh maxAge.
    db.prepare(
      `UPDATE sessions SET last_seen_at = datetime('now'),
         expires_at = datetime('now', '+${Math.max(1, Math.floor(lifetimeDays))} days')
       WHERE id = ?`
    ).run(row.session_id);
    renewal = { maxAge: lifetimeDays * 24 * 3600 };
  } else {
    db.prepare("UPDATE sessions SET last_seen_at = datetime('now') WHERE id = ?").run(row.session_id);
  }

  return { user, renewal };
}

/** Back-compat thin wrapper: validate + bump last_seen, ignoring renewal. */
export function validateSession(db: Db, token: string): SessionUser | null {
  return validateSessionDetailed(db, token)?.user ?? null;
}

export function destroySession(db: Db, token: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
}
