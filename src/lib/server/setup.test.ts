import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from './db';
import { needsSetup, createFirstAdmin } from './setup';

const KEY = 'a'.repeat(64); // 32 bytes hex

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
  process.env.SECRET_KEY = KEY;
});

describe('needsSetup', () => {
  it('returns true on an empty database', () => {
    expect(needsSetup(db)).toBe(true);
  });

  it('returns false after a user exists', async () => {
    await createFirstAdmin(db, {
      username: 'admin',
      password: 'supersecret123',
      ndUser: 'ndadmin',
      ndPass: 'ndpassword'
    });
    expect(needsSetup(db)).toBe(false);
  });
});

describe('createFirstAdmin', () => {
  it('creates an admin row with encrypted pairing', async () => {
    const id = await createFirstAdmin(db, {
      username: 'admin',
      password: 'supersecret123',
      ndUser: 'ndadmin',
      ndPass: 'ndpassword'
    });
    expect(id).toBeGreaterThan(0);
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any;
    expect(row.username).toBe('admin');
    expect(row.role).toBe('admin');
    expect(row.nav_user).toBe('ndadmin');
    // nav_password_enc should be encrypted (not the plain text)
    expect(row.nav_password_enc).not.toContain('ndpassword');
  });

  it('throws /already completed/ on second call', async () => {
    await createFirstAdmin(db, {
      username: 'admin',
      password: 'supersecret123',
      ndUser: 'ndadmin',
      ndPass: 'ndpassword'
    });
    await expect(
      createFirstAdmin(db, {
        username: 'second',
        password: 'supersecret123',
        ndUser: 'ndadmin2',
        ndPass: 'ndpassword2'
      })
    ).rejects.toThrow(/already completed/);
  });

  it('rejects a password shorter than 10 characters', async () => {
    await expect(
      createFirstAdmin(db, {
        username: 'admin',
        password: 'short',
        ndUser: 'ndadmin',
        ndPass: 'ndpassword'
      })
    ).rejects.toThrow(/at least 10 characters/);
  });
});
