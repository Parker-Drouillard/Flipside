import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from './db';
import { mintInvite } from './invites';
import { provisionUser, validUsername, ensurePersonalLibrary, type NdAdminLike } from './provision';

let db: Db;
let musicRoot: string;
let token: string;

beforeEach(() => {
  db = openDb(':memory:');
  db.prepare(`INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc) VALUES ('admin','h','admin','a','e')`).run();
  token = mintInvite(db, 1);
  musicRoot = mkdtempSync(join(tmpdir(), 'prov-'));
  process.env.SECRET_KEY = 'a'.repeat(64);
  return () => rmSync(musicRoot, { recursive: true, force: true });
});

function fakeNd(overrides: Partial<NdAdminLike> = {}): NdAdminLike & { deleted: string[]; libs: Array<{ id: any; name: string; path: string }> } {
  const deleted: string[] = [];
  const fake: any = {
    deleted,
    libs: [{ id: 1, name: 'Music Library', path: '/music' }],
    createUser: vi.fn(async (u: string) => ({ id: `nd-${u}`, userName: u })),
    deleteUser: vi.fn(async (id: string) => { deleted.push(id); }),
    listLibraries: vi.fn(async () => [...fake.libs]),
    // Mimics real Navidrome: rejects duplicate paths, and returns the id as a STRING
    // (the production bug — provisioning must never trust the create response's id).
    createLibrary: vi.fn(async (name: string, path: string) => {
      if (fake.libs.some((l: any) => l.path === path)) {
        throw new Error('Navidrome admin API POST /api/library failed (HTTP 400): {"errors":{"path":"ra.validation.unique"}}');
      }
      const id = name === 'Shared' ? 2 : 7;
      fake.libs.push({ id, name, path });
      return { id: String(id), name, path };
    }),
    setUserLibraries: vi.fn(async () => {})
  };
  Object.assign(fake, overrides);
  return fake;
}

describe('validUsername', () => {
  it('accepts lowercase alnum/dash/underscore 3-30 chars, rejects the rest', () => {
    expect(validUsername('alice')).toBe(true);
    expect(validUsername('a-b_c9')).toBe(true);
    expect(validUsername('ab')).toBe(false);
    expect(validUsername('Alice')).toBe(false);
    expect(validUsername('a b')).toBe(false);
    expect(validUsername('../etc')).toBe(false);
    expect(validUsername('x'.repeat(31))).toBe(false);
  });
});

describe('provisionUser', () => {
  it('provisions end to end', async () => {
    const nd = fakeNd();
    const result = await provisionUser(db, nd, {
      inviteToken: token, username: 'alice', password: 'pw12345678',
      musicRoot, ndMusicRoot: '/music'
    });
    expect(result.userId).toBeGreaterThan(0);
    expect(existsSync(join(musicRoot, 'users', 'alice'))).toBe(true);
    expect(nd.createLibrary).toHaveBeenCalledWith('Shared', '/music/shared');
    expect(nd.createLibrary).toHaveBeenCalledWith('alice', '/music/users/alice');
    expect(nd.setUserLibraries).toHaveBeenCalledWith('nd-alice', [7, 2]);
    const row = db.prepare("SELECT * FROM users WHERE username = 'alice'").get() as any;
    expect(row.role).toBe('member');
    expect(row.nav_user).toBe('alice');
    expect(row.library_path).toBe(join(musicRoot, 'users', 'alice'));
    expect(db.prepare('SELECT used_by_username FROM invites').get()).toMatchObject({ used_by_username: 'alice' });
    expect((db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='user.provision'").get() as any).c).toBe(1);
  });

  it('reuses an existing Shared library', async () => {
    const nd = fakeNd();
    nd.libs.push({ id: 2, name: 'Shared', path: '/music/shared' });
    await provisionUser(db, nd, { inviteToken: token, username: 'bob', password: 'pw12345678', musicRoot, ndMusicRoot: '/music' });
    expect(nd.createLibrary).toHaveBeenCalledTimes(1); // only bob's library
    expect(nd.setUserLibraries).toHaveBeenCalledWith('nd-bob', [7, 2]);
  });

  it('is retryable when a failed signup left the user library behind', async () => {
    const nd = fakeNd();
    nd.libs.push({ id: 2, name: 'Shared', path: '/music/shared' });
    nd.libs.push({ id: 9, name: 'carol', path: '/music/users/carol' }); // residue from a failed run
    await provisionUser(db, nd, { inviteToken: token, username: 'carol', password: 'pw12345678', musicRoot, ndMusicRoot: '/music' });
    expect(nd.createLibrary).not.toHaveBeenCalled();
    expect(nd.setUserLibraries).toHaveBeenCalledWith('nd-carol', [9, 2]);
  });

  it('passes numeric library ids even when create responds with string ids', async () => {
    const nd = fakeNd(); // fake's createLibrary returns id as a string by design
    await provisionUser(db, nd, { inviteToken: token, username: 'dave', password: 'pw12345678', musicRoot, ndMusicRoot: '/music' });
    const ids = (nd.setUserLibraries as any).mock.calls[0][1];
    expect(ids).toEqual([7, 2]);
    for (const id of ids) expect(typeof id).toBe('number');
  });

  it('rejects bad invite, duplicate username, weak password', async () => {
    const nd = fakeNd();
    await expect(provisionUser(db, nd, { inviteToken: 'f'.repeat(64), username: 'x9user', password: 'pw12345678', musicRoot, ndMusicRoot: '/music' }))
      .rejects.toThrow(/invite/i);
    // Insert an existing non-reserved user to test "taken" path
    db.prepare(`INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc) VALUES ('existinguser','h','member','eu','e')`).run();
    await expect(provisionUser(db, nd, { inviteToken: token, username: 'existinguser', password: 'pw12345678', musicRoot, ndMusicRoot: '/music' }))
      .rejects.toThrow(/taken/i);
    await expect(provisionUser(db, nd, { inviteToken: token, username: 'okuser', password: 'short', musicRoot, ndMusicRoot: '/music' }))
      .rejects.toThrow(/password/i);
    expect(nd.createUser).not.toHaveBeenCalled();
  });

  it('rejects reserved usernames', async () => {
    const nd = fakeNd();
    await expect(provisionUser(db, nd, { inviteToken: token, username: 'shared', password: 'pw12345678', musicRoot, ndMusicRoot: '/music' }))
      .rejects.toThrow(/reserved/i);
    expect(nd.createUser).not.toHaveBeenCalled();
  });

  it('rolls back the ND user when library assignment fails, and the invite survives', async () => {
    const nd = fakeNd({ setUserLibraries: vi.fn(async () => { throw new Error('boom'); }) });
    await expect(provisionUser(db, nd, { inviteToken: token, username: 'carol', password: 'pw12345678', musicRoot, ndMusicRoot: '/music' }))
      .rejects.toThrow(/boom/);
    expect(nd.deleted).toContain('nd-carol');
    expect(db.prepare("SELECT COUNT(*) c FROM users WHERE username='carol'").get()).toEqual({ c: 0 });
    expect(db.prepare('SELECT used_at FROM invites').get()).toMatchObject({ used_at: null });
  });
});

describe('ensurePersonalLibrary', () => {
  it('creates folder + library + updates row for an admin without library_path', async () => {
    // Insert a wizard-created admin with no library_path
    db.prepare(`INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc, library_path) VALUES ('wizard','h','admin','wizard','e', NULL)`).run();
    const adminRow = db.prepare("SELECT id FROM users WHERE username = 'wizard'").get() as { id: number };
    const nd = fakeNd();
    process.env.MUSIC_ROOT = musicRoot;
    process.env.ND_MUSIC_ROOT = '/music';

    const result = await ensurePersonalLibrary(db, nd, { id: adminRow.id, username: 'wizard', role: 'admin' });

    expect(result).toBe(join(musicRoot, 'users', 'wizard'));
    expect(existsSync(join(musicRoot, 'users', 'wizard'))).toBe(true);
    expect(nd.createLibrary).toHaveBeenCalledWith('wizard', '/music/users/wizard');
    const updated = db.prepare("SELECT library_path FROM users WHERE username = 'wizard'").get() as any;
    expect(updated.library_path).toBe(join(musicRoot, 'users', 'wizard'));
    const auditRow = db.prepare("SELECT * FROM audit_log WHERE action = 'user.personal-library'").get() as any;
    expect(auditRow).toBeTruthy();
    expect(auditRow.actor).toBe('wizard');
  });

  it('is a no-op when library_path is already set', async () => {
    const existingPath = join(musicRoot, 'users', 'wizard');
    db.prepare(`INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc, library_path) VALUES ('wizard','h','admin','wizard','e', ?)`).run(existingPath);
    const adminRow = db.prepare("SELECT id FROM users WHERE username = 'wizard'").get() as { id: number };
    const nd = fakeNd();

    const result = await ensurePersonalLibrary(db, nd, { id: adminRow.id, username: 'wizard', role: 'admin' });

    expect(result).toBe(existingPath);
    expect(nd.createLibrary).not.toHaveBeenCalled();
    expect(nd.listLibraries).not.toHaveBeenCalled();
  });

  it('throws immediately for non-admin users', async () => {
    db.prepare(`INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc) VALUES ('alice','h','member','alice','e')`).run();
    const memberRow = db.prepare("SELECT id FROM users WHERE username = 'alice'").get() as { id: number };
    const nd = fakeNd();

    await expect(ensurePersonalLibrary(db, nd, { id: memberRow.id, username: 'alice', role: 'member' }))
      .rejects.toThrow(/only valid for admin/);
    expect(nd.createLibrary).not.toHaveBeenCalled();
  });
});
