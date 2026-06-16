import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from './db';
import {
  hashPassword, verifyPassword,
  createUser, createSession, validateSession, validateSessionDetailed, destroySession,
  getUserByUsername, shouldRenew
} from './auth';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});

describe('getUserByUsername', () => {
  it('returns undefined for a non-existent user', () => {
    expect(getUserByUsername(db, 'nobody')).toBeUndefined();
  });

  it('matches case-insensitively (mobile keyboards auto-capitalize)', async () => {
    await createUser(db, {
      username: 'caseuser', password: 'pw', role: 'admin', navUser: 'p', navPasswordEnc: 'e'
    });
    expect(getUserByUsername(db, 'CaseUser')?.username).toBe('caseuser');
    expect(getUserByUsername(db, 'CASEUSER')?.username).toBe('caseuser');
  });

  it('returns undefined for a user whose disabled_at is set', async () => {
    const userId = await createUser(db, {
      username: 'disabled_user', password: 'pw', role: 'member',
      navUser: 'du', navPasswordEnc: 'enc'
    });
    db.prepare("UPDATE users SET disabled_at = datetime('now') WHERE id = ?").run(userId);
    expect(getUserByUsername(db, 'disabled_user')).toBeUndefined();
  });
});

describe('passwords', () => {
  it('hashes and verifies', async () => {
    const hash = await hashPassword('s3cret');
    expect(hash).not.toContain('s3cret');
    expect(await verifyPassword(hash, 's3cret')).toBe(true);
    expect(await verifyPassword(hash, 'wrong')).toBe(false);
  });
});

describe('sessions', () => {
  it('creates and validates a session', async () => {
    const userId = await createUser(db, {
      username: 'parker', password: 'pw', role: 'admin',
      navUser: 'parker', navPasswordEnc: 'enc'
    });
    const token = createSession(db, userId, 'test-device');
    const user = validateSession(db, token);
    expect(user?.username).toBe('parker');
    expect(user?.role).toBe('admin');
  });

  it('rejects unknown and destroyed tokens', async () => {
    const userId = await createUser(db, {
      username: 'p', password: 'pw', role: 'member', navUser: 'p', navPasswordEnc: 'e'
    });
    expect(validateSession(db, 'nope')).toBeNull();
    const token = createSession(db, userId, null);
    destroySession(db, token);
    expect(validateSession(db, token)).toBeNull();
  });

  it('rejects expired sessions', async () => {
    const userId = await createUser(db, {
      username: 'p', password: 'pw', role: 'member', navUser: 'p', navPasswordEnc: 'e'
    });
    const token = createSession(db, userId, null);
    db.prepare("UPDATE sessions SET expires_at = datetime('now', '-1 day')").run();
    expect(validateSession(db, token)).toBeNull();
  });

  it('stores the chosen lifetime_days and sets expires_at accordingly', async () => {
    const userId = await createUser(db, {
      username: 'p', password: 'pw', role: 'member', navUser: 'p', navPasswordEnc: 'e'
    });
    createSession(db, userId, 'dev', 1); // unchecked "remember me" → 1 day
    const row = db.prepare('SELECT lifetime_days FROM sessions WHERE user_id = ?').get(userId) as any;
    expect(row.lifetime_days).toBe(1);
  });
});

describe('shouldRenew (pure rolling-renewal helper)', () => {
  const now = Date.parse('2026-06-14T00:00:00Z');
  const day = 24 * 3600 * 1000;

  it('does NOT renew a fresh session (plenty of remaining time)', () => {
    // 30-day session created just now → 30 days remaining, well above midpoint.
    expect(shouldRenew(now + 30 * day, 30, now)).toBe(false);
  });

  it('renews once past the midpoint (remaining < half lifetime)', () => {
    // 30-day session with 10 days remaining → past midpoint (15) → renew.
    expect(shouldRenew(now + 10 * day, 30, now)).toBe(true);
  });

  it('does NOT renew an already-expired session', () => {
    expect(shouldRenew(now - day, 30, now)).toBe(false);
  });

  it('respects short (1-day) lifetimes', () => {
    expect(shouldRenew(now + 0.75 * day, 1, now)).toBe(false); // > half day remaining
    expect(shouldRenew(now + 0.25 * day, 1, now)).toBe(true); // < half day remaining
  });
});

describe('validateSessionDetailed renewal', () => {
  it('signals renewal and slides expiry forward when past midpoint', async () => {
    const userId = await createUser(db, {
      username: 'p', password: 'pw', role: 'member', navUser: 'p', navPasswordEnc: 'e'
    });
    const token = createSession(db, userId, 'dev', 30);
    // Force the session into the back half of its lifetime.
    db.prepare("UPDATE sessions SET expires_at = datetime('now', '+5 days') WHERE user_id = ?").run(userId);
    const res = validateSessionDetailed(db, token);
    expect(res?.user.username).toBe('p');
    expect(res?.renewal?.maxAge).toBe(30 * 24 * 3600);
    // Expiry should now be ~30 days out again.
    const exp = db.prepare('SELECT expires_at FROM sessions WHERE user_id = ?').get(userId) as any;
    const remainingDays = (Date.parse(exp.expires_at.replace(' ', 'T') + 'Z') - Date.now()) / (24 * 3600 * 1000);
    expect(remainingDays).toBeGreaterThan(29);
  });

  it('does not renew a fresh session', async () => {
    const userId = await createUser(db, {
      username: 'p', password: 'pw', role: 'member', navUser: 'p', navPasswordEnc: 'e'
    });
    const token = createSession(db, userId, 'dev', 30);
    expect(validateSessionDetailed(db, token)?.renewal).toBeNull();
  });
});
