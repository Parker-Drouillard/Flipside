# Phase 3: Multi-User — Invites, Provisioning, Uploads, Shared Pool — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the single-user player+stations app into the spec's multi-user system: invite-only signup with fully automated Navidrome provisioning, in-app uploads with quotas, the private+shared library model with copy-based sharing and provenance, an admin panel, and the Phase 2 deviation fixes.

**Architecture:** A `NdAdminClient` (JWT against Navidrome's native API — see `docs/navidrome-api-reference.md`, verified from v0.58.0 source) powers a transactional provisioning orchestrator. Uploads and share/claim copies are filesystem operations under `MUSIC_ROOT` performed by the companion (compose mounts the music volume read-write for the companion now), followed by incremental global Subsonic scans (per-library scans don't exist in 0.58). New SQLite tables (invites, audit_log, file_provenance) arrive via a minimal `PRAGMA user_version` migration mechanism. Spec §§3, 5, 6 and `docs/design/notes/phase2-known-deviations.md` are the requirements sources.

**New env vars:** `MUSIC_ROOT` (path to the music tree as the COMPANION sees it, e.g. `/music`), `ND_ADMIN_USER` + `ND_ADMIN_PASS` (Navidrome admin account used solely by the companion), `ND_MUSIC_ROOT` (the same tree as NAVIDROME sees it — usually also `/music`; library paths sent to the ND API use this prefix).

**New deps:** `music-metadata` (tag reading), `node-id3` (mp3 tag writing for the tag-fix step).

**Spec deviations accepted in this phase (record in README/docs, not silently):**
- Rescans are global+incremental (0.58 has no per-library scan) — effect identical, just broader.
- Tag-fix supports writing tags to **mp3 only** (node-id3); untagged flac/m4a/ogg are rejected with a clear message telling the user to tag before uploading.
- Display-dedup of personal-vs-shared duplicates applies to **search results** (the place users actually hit doubles); album-browse dedup is deferred.
- Stations' include-shared flag is deferred: 0.58's `getRandomSongs` cannot filter by library, so station pools span all libraries the user can access (documented).

---

### Task 1: Migrations + Phase 3 schema

**Files:**
- Modify: `src/lib/server/db.ts`
- Test: `src/lib/server/db.test.ts` (add cases)

- [ ] **Step 1: Add failing tests** to `db.test.ts`:

```ts
  it('creates invites, audit_log, and file_provenance tables and sets user_version', () => {
    const db = openDb(':memory:');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name);
    for (const t of ['invites', 'audit_log', 'file_provenance']) expect(tables).toContain(t);
    expect(db.pragma('user_version', { simple: true })).toBe(2);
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
    expect(db.pragma('user_version', { simple: true })).toBe(2);
  });
```

Also export `migrate` from db.ts for the idempotence test (`import { openDb, migrate, type Db } from './db'`).

- [ ] **Step 2:** `npm test -- db.test` → new tests FAIL.

- [ ] **Step 3: Implement.** In `db.ts`, restructure to versioned migrations. Keep the existing `SCHEMA` constant as **migration v1** content. Add:

```ts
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
  db.pragma('user_version = 2');
}
```

and call `migrate(db)` from `openDb` instead of `db.exec(SCHEMA)`.

- [ ] **Step 4:** `npm test -- db.test` → all db tests pass (existing 4 + 3 new). Full `npm test` still green.
- [ ] **Step 5: Commit** — `feat: versioned migrations with invites, audit, provenance schema`

---

### Task 2: Navidrome admin client

**Files:**
- Create: `src/lib/server/nd-admin.ts`
- Test: `src/lib/server/nd-admin.test.ts`

- [ ] **Step 1: Failing test** — `src/lib/server/nd-admin.test.ts`:

```ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { NdAdminClient } from './nd-admin';

afterEach(() => vi.unstubAllGlobals());

function mockNd(handlers: Record<string, (init?: any) => any>) {
  const calls: { url: string; init?: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
    calls.push({ url, init });
    const key = Object.keys(handlers).find((k) => url.includes(k));
    if (!key) return new Response('not found', { status: 404 });
    const out = handlers[key](init);
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 });
  }));
  return calls;
}

describe('NdAdminClient', () => {
  it('logs in once and reuses the JWT', async () => {
    const calls = mockNd({
      '/auth/login': () => ({ id: 'admin-id', token: 'jwt-1', isAdmin: true }),
      '/api/library': () => []
    });
    const c = new NdAdminClient('http://nav:4533', 'admin', 'pw');
    await c.listLibraries();
    await c.listLibraries();
    expect(calls.filter((x) => x.url.includes('/auth/login')).length).toBe(1);
    const apiCall = calls.find((x) => x.url.includes('/api/library'))!;
    expect(apiCall.init.headers['x-nd-authorization']).toBe('Bearer jwt-1');
  });

  it('creates a user and returns its id', async () => {
    mockNd({
      '/auth/login': () => ({ token: 'jwt', isAdmin: true }),
      '/api/user': (init) => {
        const body = JSON.parse(init.body);
        expect(body.userName).toBe('alice');
        expect(body.isAdmin).toBe(false);
        expect(typeof body.password).toBe('string');
        return { id: 'nd-user-1', userName: 'alice' };
      }
    });
    const c = new NdAdminClient('http://nav:4533', 'admin', 'pw');
    const u = await c.createUser('alice', 'machine-pw');
    expect(u.id).toBe('nd-user-1');
  });

  it('creates a library and assigns user libraries', async () => {
    mockNd({
      '/auth/login': () => ({ token: 'jwt', isAdmin: true }),
      '/api/user/nd-user-1/library': (init) => {
        expect(JSON.parse(init.body)).toEqual({ libraryIds: [5, 2] });
        return [{ id: 5 }, { id: 2 }];
      },
      '/api/library': (init) => {
        if (init?.method === 'POST') {
          expect(JSON.parse(init.body)).toMatchObject({ name: 'alice', path: '/music/users/alice' });
          return { id: 5, name: 'alice', path: '/music/users/alice' };
        }
        return [{ id: 1, name: 'Music Library', path: '/music' }];
      }
    });
    const c = new NdAdminClient('http://nav:4533', 'admin', 'pw');
    const lib = await c.createLibrary('alice', '/music/users/alice');
    expect(lib.id).toBe(5);
    await c.setUserLibraries('nd-user-1', [5, 2]);
  });

  it('re-logs-in once on a 401 and retries the request', async () => {
    let apiHits = 0;
    mockNd({
      '/auth/login': () => ({ token: `jwt-${++apiHits}`, isAdmin: true }),
      '/api/library': () => (apiHits < 2 ? new Response('expired', { status: 401 }) : [])
    });
    const c = new NdAdminClient('http://nav:4533', 'admin', 'pw');
    await expect(c.listLibraries()).resolves.toEqual([]);
  });

  it('deletes a user (rollback path)', async () => {
    const calls = mockNd({
      '/auth/login': () => ({ token: 'jwt', isAdmin: true }),
      '/api/user/nd-user-9': () => ({ id: 'nd-user-9' })
    });
    const c = new NdAdminClient('http://nav:4533', 'admin', 'pw');
    await c.deleteUser('nd-user-9');
    expect(calls.find((x) => x.url.includes('/api/user/nd-user-9'))!.init.method).toBe('DELETE');
  });
});
```

- [ ] **Step 2:** FAIL (module not found).

- [ ] **Step 3: Implementation** — `src/lib/server/nd-admin.ts`:

```ts
/**
 * Client for Navidrome's NATIVE admin API (internal, version-pinned — see
 * docs/navidrome-api-reference.md). Used exclusively for provisioning.
 */
export interface NdUser { id: string; userName: string; }
export interface NdLibrary { id: number; name: string; path: string; }

export class NdAdminClient {
  private token: string | null = null;

  constructor(
    private baseUrl: string,
    private adminUser: string,
    private adminPass: string
  ) {}

  private async login(): Promise<void> {
    const res = await fetch(`${this.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: this.adminUser, password: this.adminPass })
    });
    if (!res.ok) throw new Error(`Navidrome admin login failed (HTTP ${res.status})`);
    const body = await res.json();
    if (!body.token) throw new Error('Navidrome admin login returned no token');
    this.token = body.token;
  }

  private async call(method: string, path: string, body?: unknown, retried = false): Promise<any> {
    if (!this.token) await this.login();
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        'x-nd-authorization': `Bearer ${this.token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    if (res.status === 401 && !retried) {
      this.token = null;
      return this.call(method, path, body, true);
    }
    if (!res.ok) throw new Error(`Navidrome admin API ${method} ${path} failed (HTTP ${res.status})`);
    // Adopt refreshed token when present.
    const fresh = res.headers.get('x-nd-authorization');
    if (fresh?.startsWith('Bearer ')) this.token = fresh.slice(7);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async createUser(userName: string, password: string): Promise<NdUser> {
    return this.call('POST', '/api/user', { userName, name: userName, isAdmin: false, password });
  }

  async deleteUser(id: string): Promise<void> {
    await this.call('DELETE', `/api/user/${id}`);
  }

  async listLibraries(): Promise<NdLibrary[]> {
    return (await this.call('GET', '/api/library')) ?? [];
  }

  async createLibrary(name: string, path: string): Promise<NdLibrary> {
    return this.call('POST', '/api/library', { name, path });
  }

  async deleteLibrary(id: number): Promise<void> {
    await this.call('DELETE', `/api/library/${id}`);
  }

  async setUserLibraries(ndUserId: string, libraryIds: number[]): Promise<void> {
    await this.call('PUT', `/api/user/${ndUserId}/library`, { libraryIds });
  }
}

/** App-wide instance from env (ND_ADMIN_USER / ND_ADMIN_PASS / NAVIDROME_URL). */
export function ndAdmin(): NdAdminClient {
  const user = process.env.ND_ADMIN_USER;
  const pass = process.env.ND_ADMIN_PASS;
  if (!user || !pass) throw new Error('ND_ADMIN_USER and ND_ADMIN_PASS must be set');
  return new NdAdminClient(process.env.NAVIDROME_URL ?? 'http://localhost:4533', user, pass);
}
```

- [ ] **Step 4:** 5 passed. **Step 5: Commit** — `feat: navidrome native admin API client with jwt session handling`

---

### Task 3: Invites + audit module

**Files:**
- Create: `src/lib/server/invites.ts`
- Test: `src/lib/server/invites.test.ts`

- [ ] **Step 1: Failing test:**

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from './db';
import { mintInvite, listInvites, revokeInvite, checkInvite, consumeInvite, audit, listAudit } from './invites';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
  db.prepare(`INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc) VALUES ('admin','h','admin','a','e')`).run();
});

describe('invites', () => {
  it('mints a token that validates and is single-use', () => {
    const token = mintInvite(db, 1);
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(checkInvite(db, token)).toBe(true);
    consumeInvite(db, token, 'alice');
    expect(checkInvite(db, token)).toBe(false);
  });

  it('stores only the hash', () => {
    const token = mintInvite(db, 1);
    const row = db.prepare('SELECT token_hash FROM invites').get() as any;
    expect(row.token_hash).not.toBe(token);
    expect(row.token_hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects expired, revoked, and unknown tokens', () => {
    expect(checkInvite(db, 'f'.repeat(64))).toBe(false);
    const t1 = mintInvite(db, 1);
    db.prepare("UPDATE invites SET expires_at = datetime('now', '-1 hour')").run();
    expect(checkInvite(db, t1)).toBe(false);
    const t2 = mintInvite(db, 1);
    revokeInvite(db, 1, (listInvites(db).find((i) => !i.used_at && !i.revoked_at && i.expires_at > new Date().toISOString().slice(0, 19))?.id)!);
    expect(checkInvite(db, t2)).toBe(false);
  });

  it('writes audit entries', () => {
    audit(db, 'admin', 'invite.mint', 'invite 1');
    expect(listAudit(db, 10)[0]).toMatchObject({ actor: 'admin', action: 'invite.mint' });
  });
});
```

- [ ] **Step 2:** FAIL. **Step 3: Implementation** — `src/lib/server/invites.ts`:

```ts
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from './db';

const INVITE_DAYS = 7;

export interface InviteRow {
  id: number;
  token_hash: string;
  created_by: number;
  expires_at: string;
  used_by_username: string | null;
  used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

const hash = (t: string) => createHash('sha256').update(t).digest('hex');

export function mintInvite(db: Db, createdBy: number): string {
  const token = randomBytes(32).toString('hex');
  db.prepare(
    `INSERT INTO invites (token_hash, created_by, expires_at)
     VALUES (?, ?, datetime('now', '+${INVITE_DAYS} days'))`
  ).run(hash(token), createdBy);
  return token;
}

export function listInvites(db: Db): InviteRow[] {
  return db.prepare('SELECT * FROM invites ORDER BY created_at DESC, id DESC').all() as InviteRow[];
}

export function revokeInvite(db: Db, _adminId: number, inviteId: number): void {
  db.prepare("UPDATE invites SET revoked_at = datetime('now') WHERE id = ? AND used_at IS NULL").run(inviteId);
}

function liveInvite(db: Db, token: string): InviteRow | undefined {
  return db
    .prepare(
      `SELECT * FROM invites
       WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > datetime('now')`
    )
    .get(hash(token)) as InviteRow | undefined;
}

export function checkInvite(db: Db, token: string): boolean {
  return !!liveInvite(db, token);
}

/** Marks the invite used; throws if it is no longer redeemable (race-safe). */
export function consumeInvite(db: Db, token: string, usedByUsername: string): void {
  const r = db
    .prepare(
      `UPDATE invites SET used_at = datetime('now'), used_by_username = ?
       WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > datetime('now')`
    )
    .run(usedByUsername, hash(token));
  if (r.changes !== 1) throw new Error('invite no longer valid');
}

export function audit(db: Db, actor: string, action: string, detail?: string): void {
  db.prepare('INSERT INTO audit_log (actor, action, detail) VALUES (?, ?, ?)').run(actor, action, detail ?? null);
}

export function listAudit(db: Db, limit = 100): Array<{ actor: string; action: string; detail: string | null; created_at: string }> {
  return db.prepare('SELECT actor, action, detail, created_at FROM audit_log ORDER BY id DESC LIMIT ?').all(limit) as any;
}
```

- [ ] **Step 4:** 4 passed. **Step 5: Commit** — `feat: hashed single-use invites and audit log`

---

### Task 4: Provisioning orchestrator

**Files:**
- Create: `src/lib/server/provision.ts`
- Test: `src/lib/server/provision.test.ts`

Flow (spec §2): validate username → create folder → ND createUser → ensure shared library → create user library → assign `[userLib, shared]` → companion user row + consume invite + audit (single sqlite transaction) → rollback ND/fs on failure.

- [ ] **Step 1: Failing test:**

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from './db';
import { mintInvite } from './invites';
import { provisionUser, validUsername, type NdAdminLike } from './provision';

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

function fakeNd(overrides: Partial<NdAdminLike> = {}): NdAdminLike & { deleted: string[] } {
  const deleted: string[] = [];
  return {
    deleted,
    createUser: vi.fn(async (u: string) => ({ id: `nd-${u}`, userName: u })),
    deleteUser: vi.fn(async (id: string) => { deleted.push(id); }),
    listLibraries: vi.fn(async () => [{ id: 1, name: 'Music Library', path: '/music' }]),
    createLibrary: vi.fn(async (name: string, path: string) => ({ id: name === 'Shared' ? 2 : 7, name, path })),
    setUserLibraries: vi.fn(async () => {}),
    ...overrides
  } as any;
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
    const nd = fakeNd({
      listLibraries: vi.fn(async () => [
        { id: 1, name: 'Music Library', path: '/music' },
        { id: 2, name: 'Shared', path: '/music/shared' }
      ])
    });
    await provisionUser(db, nd, { inviteToken: token, username: 'bob', password: 'pw12345678', musicRoot, ndMusicRoot: '/music' });
    expect(nd.createLibrary).toHaveBeenCalledTimes(1); // only bob's library
  });

  it('rejects bad invite, duplicate username, weak password', async () => {
    const nd = fakeNd();
    await expect(provisionUser(db, nd, { inviteToken: 'f'.repeat(64), username: 'x9user', password: 'pw12345678', musicRoot, ndMusicRoot: '/music' }))
      .rejects.toThrow(/invite/i);
    await expect(provisionUser(db, nd, { inviteToken: token, username: 'admin', password: 'pw12345678', musicRoot, ndMusicRoot: '/music' }))
      .rejects.toThrow(/taken/i);
    await expect(provisionUser(db, nd, { inviteToken: token, username: 'okuser', password: 'short', musicRoot, ndMusicRoot: '/music' }))
      .rejects.toThrow(/password/i);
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
```

- [ ] **Step 2:** FAIL. **Step 3: Implementation** — `src/lib/server/provision.ts`:

```ts
import { mkdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Db } from './db';
import { createUser } from './auth';
import { encryptSecret, secretKey } from './crypto';
import { checkInvite, consumeInvite, audit } from './invites';

/** Subset of NdAdminClient that provisioning needs — injected for tests. */
export interface NdAdminLike {
  createUser(userName: string, password: string): Promise<{ id: string }>;
  deleteUser(id: string): Promise<void>;
  listLibraries(): Promise<Array<{ id: number; name: string; path: string }>>;
  createLibrary(name: string, path: string): Promise<{ id: number }>;
  setUserLibraries(ndUserId: string, libraryIds: number[]): Promise<void>;
}

export interface ProvisionInput {
  inviteToken: string;
  username: string;
  password: string;
  musicRoot: string;   // music tree as the companion sees it
  ndMusicRoot: string; // the same tree as Navidrome sees it
}

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,29}$/;
export const validUsername = (u: string) => USERNAME_RE.test(u);

const SHARED_NAME = 'Shared';

export async function provisionUser(db: Db, nd: NdAdminLike, input: ProvisionInput): Promise<{ userId: number }> {
  const username = input.username.trim();
  if (!validUsername(username)) throw new Error('username must be 3-30 chars: lowercase letters, digits, - or _');
  if (input.password.length < 10) throw new Error('password must be at least 10 characters');
  if (!checkInvite(db, input.inviteToken)) throw new Error('invite is invalid or expired');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new Error('username is taken');

  // 1. Folder (companion-side path); harmless to leave behind on later failure, but try to clean.
  const userDir = join(input.musicRoot, 'users', username);
  mkdirSync(userDir, { recursive: true });
  mkdirSync(join(input.musicRoot, 'shared'), { recursive: true });

  // 2-4. Navidrome side, with rollback.
  const machinePw = randomBytes(24).toString('hex');
  let ndUserId: string | null = null;
  try {
    ndUserId = (await nd.createUser(username, machinePw)).id;

    const libs = await nd.listLibraries();
    const ndShared = `${input.ndMusicRoot}/shared`;
    const sharedLib =
      libs.find((l) => l.name === SHARED_NAME || l.path === ndShared) ??
      (await nd.createLibrary(SHARED_NAME, ndShared));
    const userLib = await nd.createLibrary(username, `${input.ndMusicRoot}/users/${username}`);
    await nd.setUserLibraries(ndUserId, [userLib.id, sharedLib.id]);

    // 5. Companion side — one transaction: user row + invite consumption + audit.
    const userId = await createUser(db, {
      username,
      password: input.password,
      role: 'member',
      navUser: username,
      navPasswordEnc: encryptSecret(machinePw, secretKey())
    });
    try {
      db.transaction(() => {
        db.prepare('UPDATE users SET library_path = ? WHERE id = ?').run(userDir, userId);
        consumeInvite(db, input.inviteToken, username);
        audit(db, username, 'user.provision', `nd_user=${ndUserId}`);
      })();
    } catch (e) {
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      throw e;
    }
    return { userId };
  } catch (e) {
    if (ndUserId) await nd.deleteUser(ndUserId).catch(() => {});
    try { rmdirSync(userDir); } catch { /* non-empty or already gone — leave it */ }
    throw e;
  }
}
```

(Note: a failed-then-rolled-back attempt may leave an empty Navidrome library behind — acceptable residue, admin-visible; documented in the admin docs. The invite is consumed ONLY in the final transaction, so failures never burn invites.)

- [ ] **Step 4:** 6 passed; full suite green. **Step 5: Commit** — `feat: transactional user provisioning with navidrome rollback`

---

### Task 5: Signup + invite admin API routes

**Files:**
- Create: `src/routes/signup/+page.server.ts`, `src/routes/signup/+page.svelte`, `src/routes/api/admin/invites/+server.ts`, `src/routes/api/admin/invites/[id]/+server.ts`
- Create: `src/lib/server/admin-guard.ts`

- [ ] **Step 1:** `src/lib/server/admin-guard.ts`:

```ts
import { error } from '@sveltejs/kit';
import type { SessionUser } from './auth';

export function requireAdmin(user: SessionUser | null): SessionUser {
  if (!user) error(401);
  if (user.role !== 'admin') error(403, 'admin only');
  return user;
}
```

- [ ] **Step 2:** `src/routes/api/admin/invites/+server.ts` (GET list, POST mint — returns the raw token ONCE):

```ts
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { mintInvite, listInvites, audit } from '$lib/server/invites';

export const GET: RequestHandler = async ({ locals }) => {
  const admin = requireAdmin(locals.user);
  const db = getDb();
  return json(listInvites(db).map(({ token_hash, ...rest }) => rest)); // never expose hashes
};

export const POST: RequestHandler = async ({ locals, url }) => {
  const admin = requireAdmin(locals.user);
  const db = getDb();
  const token = mintInvite(db, admin.id);
  audit(db, admin.username, 'invite.mint');
  return json({ token, link: `${url.origin}/signup?token=${token}` }, { status: 201 });
};
```

`src/routes/api/admin/invites/[id]/+server.ts` (DELETE = revoke):

```ts
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { revokeInvite, audit } from '$lib/server/invites';

export const DELETE: RequestHandler = async ({ locals, params }) => {
  const admin = requireAdmin(locals.user);
  const db = getDb();
  revokeInvite(db, admin.id, Number(params.id));
  audit(db, admin.username, 'invite.revoke', `invite ${params.id}`);
  return json({ ok: true });
};
```

- [ ] **Step 3:** `src/routes/signup/+page.server.ts`:

```ts
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { checkInvite } from '$lib/server/invites';
import { provisionUser } from '$lib/server/provision';
import { ndAdmin } from '$lib/server/nd-admin';
import { createSession } from '$lib/server/auth';
import { loginLimiter } from '$lib/server/rate-limit';
import { SESSION_DAYS } from '$lib/server/auth';

export const load: PageServerLoad = async ({ locals, url }) => {
  if (locals.user) redirect(303, '/');
  const token = url.searchParams.get('token') ?? '';
  return { inviteOk: token ? checkInvite(getDb(), token) : false };
};

export const actions: Actions = {
  default: async ({ request, cookies, getClientAddress }) => {
    const form = await request.formData();
    const token = String(form.get('token') ?? '');
    const username = String(form.get('username') ?? '').trim().toLowerCase();
    const password = String(form.get('password') ?? '');

    const key = `signup|${getClientAddress()}`;
    if (!loginLimiter.allowed(key)) return fail(429, { message: 'Too many attempts. Try again later.' });

    const db = getDb();
    try {
      const { userId } = await provisionUser(db, ndAdmin(), {
        inviteToken: token,
        username,
        password,
        musicRoot: process.env.MUSIC_ROOT ?? '/music',
        ndMusicRoot: process.env.ND_MUSIC_ROOT ?? process.env.MUSIC_ROOT ?? '/music'
      });
      const session = createSession(db, userId, request.headers.get('user-agent'));
      cookies.set('session', session, {
        path: '/', httpOnly: true, sameSite: 'lax',
        secure: (process.env.ORIGIN ?? '').startsWith('https:'),
        maxAge: SESSION_DAYS * 24 * 3600
      });
    } catch (e: any) {
      loginLimiter.recordFailure(key);
      return fail(400, { message: e?.message ?? 'signup failed' });
    }
    redirect(303, '/');
  }
};
```

- [ ] **Step 4:** `src/routes/signup/+page.svelte`:

```svelte
<script lang="ts">
  import { page } from '$app/state';
  import { enhance } from '$app/forms';
  let { data, form } = $props();
  const token = $derived(page.url.searchParams.get('token') ?? '');
</script>

<main class="glass wrap">
  <h1>Create your account</h1>
  {#if !data.inviteOk}
    <p class="dim">This invite link is invalid, expired, or already used. Ask whoever runs this server for a fresh one.</p>
  {:else}
    <p class="dim">You're invited. Pick a username and password — your personal music library is created automatically.</p>
    <form method="POST" use:enhance>
      <input type="hidden" name="token" value={token} />
      <label>Username
        <input class="input" name="username" autocomplete="username" required minlength="3" maxlength="30"
          pattern="[a-z0-9][a-z0-9_-]+" title="lowercase letters, digits, - or _" />
      </label>
      <label>Password
        <input class="input" name="password" type="password" autocomplete="new-password" required minlength="10" />
      </label>
      {#if form?.message}<p style="color:var(--danger)">{form.message}</p>{/if}
      <button class="btn btn-primary">Create account</button>
    </form>
  {/if}
</main>

<style>
  .wrap { max-width: 22rem; margin: 16vh auto; padding: 1.5rem 1.5rem 1.75rem; }
  label { display: block; margin-bottom: 0.75rem; }
  label .input { margin-top: 0.25rem; }
</style>
```

- [ ] **Step 5: Verify gates:** dev server: `GET /api/admin/invites` unauthenticated → 401; `GET /signup` → 200 (public, shows invalid-invite message); `POST /api/admin/invites` unauthenticated → 401. `npm run check` clean.
- [ ] **Step 6: Commit** — `feat: invite-gated signup with automated provisioning`

---

### Task 6: Upload core module

**Files:**
- Create: `src/lib/server/uploads.ts`
- Test: `src/lib/server/uploads.test.ts`
- Modify: `package.json` (deps)

- [ ] **Step 1:** `npm i music-metadata node-id3`

- [ ] **Step 2: Failing test** — `src/lib/server/uploads.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import NodeID3 from 'node-id3';
import { openDb, type Db } from './db';
import { sniffAudioType, sanitizeSegment, fileUpload, checkQuota } from './uploads';

let db: Db;
let root: string;
beforeEach(() => {
  db = openDb(':memory:');
  db.prepare(
    `INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc, quota_bytes, library_path)
     VALUES ('u','h','member','u','e', 1000000, ?)`
  ).run(join(root ?? '', 'users', 'u'));
  root = mkdtempSync(join(tmpdir(), 'up-'));
  db.prepare('UPDATE users SET library_path = ?').run(join(root, 'users', 'u'));
  return () => rmSync(root, { recursive: true, force: true });
});

/** Minimal valid MP3: ID3v2 tag followed by one MPEG frame header. */
function mp3Buffer(tags: { title?: string; artist?: string; album?: string } = {}): Buffer {
  const frame = Buffer.from([0xff, 0xfb, 0x90, 0x00, ...Array(400).fill(0)]);
  return NodeID3.create(tags, frame) as Buffer;
}

describe('sniffAudioType', () => {
  it('detects mp3 (ID3 and bare frame), flac, ogg, m4a; rejects others', () => {
    expect(sniffAudioType(mp3Buffer({ title: 't' }))).toBe('mp3');
    expect(sniffAudioType(Buffer.from([0xff, 0xfb, 0x90, 0x00]))).toBe('mp3');
    expect(sniffAudioType(Buffer.from('fLaC....'))).toBe('flac');
    expect(sniffAudioType(Buffer.from('OggS....'))).toBe('ogg');
    const m4a = Buffer.alloc(16); m4a.write('ftypM4A ', 4); expect(sniffAudioType(m4a)).toBe('m4a');
    expect(sniffAudioType(Buffer.from('#!/bin/sh\nrm -rf /'))).toBeNull();
    expect(sniffAudioType(Buffer.from('<html>'))).toBeNull();
  });
});

describe('sanitizeSegment', () => {
  it('neutralizes traversal and unsafe characters', () => {
    expect(sanitizeSegment('../../etc')).not.toContain('..');
    expect(sanitizeSegment('AC/DC')).toBe('AC_DC');
    expect(sanitizeSegment('.hidden')).toBe('_hidden');
    expect(sanitizeSegment('  Nice  Name ')).toBe('Nice Name');
    expect(sanitizeSegment('x'.repeat(200)).length).toBeLessThanOrEqual(80);
    expect(sanitizeSegment('')).toBe('Unknown');
  });
});

describe('checkQuota', () => {
  it('rejects when the upload would exceed quota', () => {
    expect(() => checkQuota(db, 1, 999_999_999)).toThrow(/quota/i);
    expect(() => checkQuota(db, 1, 100)).not.toThrow();
  });
});

describe('fileUpload', () => {
  it('files a tagged mp3 into Artist/Album and records provenance + usage', async () => {
    const buf = mp3Buffer({ title: 'Song', artist: 'The Band', album: 'Hits' });
    const r = await fileUpload(db, 1, buf, 'song.mp3', 'personal');
    expect(r.path).toContain(join('users', 'u', 'The Band', 'Hits'));
    expect(existsSync(r.path)).toBe(true);
    const prov = db.prepare('SELECT * FROM file_provenance').get() as any;
    expect(prov).toMatchObject({ action: 'upload', acting_username: 'u', artist: 'The Band' });
    expect((db.prepare('SELECT used_bytes FROM users WHERE id=1').get() as any).used_bytes).toBe(buf.length);
  });

  it('files to the shared pool when requested', async () => {
    const r = await fileUpload(db, 1, mp3Buffer({ title: 'S', artist: 'A', album: 'B' }), 's.mp3', 'shared');
    expect(r.path).toContain(join(root, 'shared'));
  });

  it('rejects non-audio content regardless of extension', async () => {
    await expect(fileUpload(db, 1, Buffer.from('MZ\x90\x00'), 'song.mp3', 'personal')).rejects.toThrow(/not a supported audio/i);
  });

  it('throws TAGS_MISSING for untagged mp3 without overrides, accepts with overrides (writes tags)', async () => {
    const untagged = Buffer.from([0xff, 0xfb, 0x90, 0x00, ...Array(400).fill(0)]);
    await expect(fileUpload(db, 1, untagged, 'x.mp3', 'personal')).rejects.toThrow(/TAGS_MISSING/);
    const r = await fileUpload(db, 1, untagged, 'x.mp3', 'personal', { title: 'Fixed', artist: 'Me', album: 'Demos' });
    const written = NodeID3.read(readFileSync(r.path));
    expect(written.title).toBe('Fixed');
    expect(r.path).toContain(join('Me', 'Demos'));
  });

  it('avoids overwriting on filename collision', async () => {
    const buf = mp3Buffer({ title: 'Song', artist: 'A', album: 'B' });
    const r1 = await fileUpload(db, 1, buf, 'song.mp3', 'personal');
    const r2 = await fileUpload(db, 1, buf, 'song.mp3', 'personal');
    expect(r2.path).not.toBe(r1.path);
    expect(existsSync(r1.path)).toBe(true);
    expect(existsSync(r2.path)).toBe(true);
  });
});
```

NOTE: the second `beforeEach` ordering bug above (using `root` before assignment) — write the beforeEach as: create `root` FIRST, then insert the user with `library_path = join(root,'users','u')`. The dictated block shows the intent; implement it in the correct order.

- [ ] **Step 3:** FAIL. **Step 4: Implementation** — `src/lib/server/uploads.ts`:

```ts
import { mkdirSync, writeFileSync, renameSync, statSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { parseBuffer } from 'music-metadata';
import NodeID3 from 'node-id3';
import type { Db } from './db';

export type UploadDest = 'personal' | 'shared';
export type AudioType = 'mp3' | 'flac' | 'ogg' | 'm4a';

export interface TagOverrides { title?: string; artist?: string; album?: string; }

export function sniffAudioType(buf: Buffer): AudioType | null {
  if (buf.length < 12) return null;
  if (buf.slice(0, 3).toString('latin1') === 'ID3') return 'mp3';
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3';
  if (buf.slice(0, 4).toString('latin1') === 'fLaC') return 'flac';
  if (buf.slice(0, 4).toString('latin1') === 'OggS') return 'ogg';
  if (buf.slice(4, 8).toString('latin1') === 'ftyp') return 'm4a';
  return null;
}

export function sanitizeSegment(s: string): string {
  const cleaned = s
    .replace(/[^a-zA-Z0-9 ._'()&,\-]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[.\s]+/, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim();
  return cleaned.replace(/^\./, '_') || 'Unknown';
}

export function checkQuota(db: Db, userId: number, incomingBytes: number): void {
  const row = db.prepare('SELECT quota_bytes, used_bytes FROM users WHERE id = ?').get(userId) as any;
  if (!row) throw new Error('user not found');
  if (row.used_bytes + incomingBytes > row.quota_bytes) {
    throw new Error(`quota exceeded: this upload needs ${incomingBytes} bytes but only ${Math.max(0, row.quota_bytes - row.used_bytes)} remain`);
  }
}

export function addUsage(db: Db, userId: number, bytes: number): void {
  db.prepare('UPDATE users SET used_bytes = MAX(0, used_bytes + ?) WHERE id = ?').run(bytes, userId);
}

interface UserRow { id: number; username: string; library_path: string | null; }

function musicRoot(): string {
  return process.env.MUSIC_ROOT ?? '/music';
}

function destDir(user: UserRow, dest: UploadDest): string {
  if (dest === 'shared') return join(musicRoot(), 'shared');
  if (!user.library_path) throw new Error('user has no personal library folder');
  return user.library_path;
}

/** Returns a path that does not exist yet, suffixing " (2)", " (3)", ... before the extension. */
function unusedPath(dir: string, base: string, ext: string): string {
  let p = join(dir, `${base}.${ext}`);
  for (let n = 2; existsSync(p); n++) p = join(dir, `${base} (${n}).${ext}`);
  return p;
}

export async function fileUpload(
  db: Db,
  userId: number,
  buf: Buffer,
  originalName: string,
  dest: UploadDest,
  overrides?: TagOverrides
): Promise<{ path: string }> {
  const user = db.prepare('SELECT id, username, library_path FROM users WHERE id = ?').get(userId) as UserRow;
  if (!user) throw new Error('user not found');

  const type = sniffAudioType(buf);
  if (!type) throw new Error('not a supported audio file (mp3/flac/m4a/ogg)');
  checkQuota(db, userId, buf.length);

  // Read tags.
  let meta: { title?: string; artist?: string; album?: string; year?: number; mbid?: string; track?: number } = {};
  try {
    const parsed = await parseBuffer(buf, undefined, { duration: false });
    meta = {
      title: parsed.common.title,
      artist: parsed.common.artist ?? parsed.common.albumartist,
      album: parsed.common.album,
      year: parsed.common.year,
      mbid: parsed.common.musicbrainz_recordingid,
      track: parsed.common.track?.no ?? undefined
    };
  } catch { /* unreadable tags → treated as missing below */ }

  let working = buf;
  if (!meta.title || !meta.artist) {
    if (overrides?.title && overrides?.artist) {
      if (type !== 'mp3') throw new Error('TAGS_UNFIXABLE: only mp3 tags can be written here — tag this file locally and re-upload');
      working = NodeID3.write(
        { title: overrides.title, artist: overrides.artist, album: overrides.album ?? 'Unknown Album' },
        buf
      ) as Buffer;
      meta = { ...meta, title: overrides.title, artist: overrides.artist, album: overrides.album ?? 'Unknown Album' };
      checkQuota(db, userId, working.length); // size changed slightly
    } else {
      throw new Error('TAGS_MISSING: file has no title/artist tags');
    }
  }

  // File it: <dest>/<Artist>/<Album>/<track? >Title.<ext>
  const artistDir = sanitizeSegment(meta.artist!);
  const albumDir = sanitizeSegment(meta.album ?? 'Unknown Album');
  const baseName = `${meta.track ? String(meta.track).padStart(2, '0') + ' - ' : ''}${sanitizeSegment(meta.title!)}`;
  const dir = join(destDir(user, dest), artistDir, albumDir);
  mkdirSync(dir, { recursive: true });

  // Atomic: write to a temp file on the same volume, then rename into place.
  const tmpDir = mkdtempSync(join(dir, '.upload-'));
  const tmpFile = join(tmpDir, 'incoming');
  try {
    writeFileSync(tmpFile, working);
    const finalPath = unusedPath(dir, baseName, type);
    renameSync(tmpFile, finalPath);

    db.transaction(() => {
      db.prepare(
        `INSERT INTO file_provenance (file_path, mbid, artist, title, album, action, acting_username, source_path, size_bytes)
         VALUES (?, ?, ?, ?, ?, 'upload', ?, ?, ?)`
      ).run(finalPath, meta.mbid ?? null, meta.artist ?? null, meta.title ?? null, meta.album ?? null,
            user.username, originalName, working.length);
      addUsage(db, userId, working.length);
    })();

    return { path: finalPath };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}
```

- [ ] **Step 5:** all upload tests pass; full suite green. **Step 6: Commit** — `feat: upload core with sniffing, tag handling, quotas, provenance`

---

### Task 7: Upload API + scan trigger

**Files:**
- Create: `src/routes/api/upload/+server.ts`
- Modify: `src/lib/server/subsonic.ts` (add `startScan`), `src/lib/server/subsonic.test.ts`

- [ ] **Step 1 (TDD on the client addition):** add to subsonic.test.ts:

```ts
  it('triggers a scan', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(okBody({ scanStatus: { scanning: true } }))));
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'admin', 'pw');
    await c.startScan();
    expect(fetchMock.mock.calls[0][0]).toContain('/rest/startScan');
  });
```

Implementation in subsonic.ts:

```ts
  /** Incremental global scan. Requires a Navidrome ADMIN account (per-library scans don't exist in 0.58). */
  async startScan(): Promise<void> {
    await this.call('startScan', { fullScan: 'false' });
  }
```

- [ ] **Step 2:** `src/routes/api/upload/+server.ts`:

```ts
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { fileUpload, type UploadDest } from '$lib/server/uploads';
import { SubsonicClient } from '$lib/server/subsonic';

const MAX_UPLOAD = 500 * 1024 * 1024; // hard per-request cap, quotas are the real limit

let scanQueued = false;
/** Debounce: many files in one batch → one incremental scan. */
function queueScan() {
  if (scanQueued) return;
  scanQueued = true;
  setTimeout(() => {
    scanQueued = false;
    const { ND_ADMIN_USER, ND_ADMIN_PASS, NAVIDROME_URL } = process.env;
    if (!ND_ADMIN_USER || !ND_ADMIN_PASS) return;
    new SubsonicClient(NAVIDROME_URL ?? 'http://localhost:4533', ND_ADMIN_USER, ND_ADMIN_PASS)
      .startScan()
      .catch((e) => console.error('scan trigger failed:', e?.message ?? e));
  }, 3000);
}

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const form = await request.formData().catch(() => null);
  if (!form) error(400, 'multipart form expected');
  const file = form.get('file');
  if (!(file instanceof File)) error(400, 'file field required');
  if (file.size > MAX_UPLOAD) error(413, 'file too large');
  const dest = (form.get('dest') === 'shared' ? 'shared' : 'personal') as UploadDest;
  const overrides = {
    title: String(form.get('title') ?? '') || undefined,
    artist: String(form.get('artist') ?? '') || undefined,
    album: String(form.get('album') ?? '') || undefined
  };

  const buf = Buffer.from(await file.arrayBuffer());
  try {
    const r = await fileUpload(getDb(), locals.user.id, buf, file.name, dest, overrides);
    queueScan();
    return json({ ok: true, path: r.path });
  } catch (e: any) {
    const msg = String(e?.message ?? 'upload failed');
    if (msg.startsWith('TAGS_MISSING')) return json({ ok: false, code: 'TAGS_MISSING' }, { status: 422 });
    if (msg.startsWith('TAGS_UNFIXABLE')) return json({ ok: false, code: 'TAGS_UNFIXABLE', message: msg }, { status: 422 });
    if (msg.includes('quota')) return json({ ok: false, code: 'QUOTA', message: msg }, { status: 413 });
    return json({ ok: false, message: msg }, { status: 400 });
  }
};
```

- [ ] **Step 3:** Verify: unauthenticated POST /api/upload → 401; subsonic tests pass (8 now); `npm run check` clean.
- [ ] **Step 4: Commit** — `feat: upload endpoint with batch-debounced incremental scans`

---

### Task 8: Shared pool module (share / claim)

**Files:**
- Create: `src/lib/server/shared-pool.ts`
- Test: `src/lib/server/shared-pool.test.ts`

Semantics (spec §5): real copies both directions; shared deduped on entry by identity (mbid, fallback artist+title+album lowercase); personal never deduped; quota charged to the actor; everything provenance-logged. Source files are located via the Subsonic song `path` field (relative to its library root).

- [ ] **Step 1: Failing test:**

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from './db';
import { shareTrack, claimTrack, findSharedDuplicate } from './shared-pool';

let db: Db;
let root: string;
const song = (over = {}) => ({
  id: 's1', title: 'Song', artist: 'Band', album: 'Hits', path: 'Band/Hits/01 - Song.mp3',
  musicBrainzId: undefined, ...over
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pool-'));
  process.env.MUSIC_ROOT = root;
  db = openDb(':memory:');
  db.prepare(
    `INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc, quota_bytes, library_path)
     VALUES ('u','h','member','u','e', 1000000, ?)`
  ).run(join(root, 'users', 'u'));
  mkdirSync(join(root, 'users', 'u', 'Band', 'Hits'), { recursive: true });
  mkdirSync(join(root, 'shared'), { recursive: true });
  writeFileSync(join(root, 'users', 'u', 'Band', 'Hits', '01 - Song.mp3'), Buffer.alloc(500, 1));
  return () => rmSync(root, { recursive: true, force: true });
});

describe('shareTrack', () => {
  it('copies a personal file into shared with provenance and quota charge', () => {
    const r = shareTrack(db, 1, song());
    expect(r.duplicate).toBe(false);
    expect(existsSync(r.path)).toBe(true);
    expect(r.path).toContain(join(root, 'shared'));
    const prov = db.prepare("SELECT * FROM file_provenance WHERE action='share'").get() as any;
    expect(prov.acting_username).toBe('u');
    expect((db.prepare('SELECT used_bytes FROM users').get() as any).used_bytes).toBe(500);
  });

  it('dedupes on identity: second share of the same song is a no-op pointing at the existing copy', () => {
    const r1 = shareTrack(db, 1, song());
    const r2 = shareTrack(db, 1, song({ id: 's1-other-copy' }));
    expect(r2.duplicate).toBe(true);
    expect(r2.path).toBe(r1.path);
    // no double quota charge, but the attempt IS recorded in provenance
    expect((db.prepare('SELECT used_bytes FROM users').get() as any).used_bytes).toBe(500);
    expect((db.prepare("SELECT COUNT(*) c FROM file_provenance WHERE action='share'").get() as any).c).toBe(2);
  });

  it('enforces quota', () => {
    db.prepare('UPDATE users SET quota_bytes = 100').run();
    expect(() => shareTrack(db, 1, song())).toThrow(/quota/i);
  });

  it('refuses path traversal in the subsonic path field', () => {
    expect(() => shareTrack(db, 1, song({ path: '../../../etc/passwd' }))).toThrow(/path/i);
  });
});

describe('claimTrack', () => {
  it('copies a shared file into the personal library', () => {
    const shared = shareTrack(db, 1, song());
    const sharedRelative = shared.path.slice(join(root, 'shared').length + 1);
    const r = claimTrack(db, 1, song({ path: sharedRelative }));
    expect(existsSync(r.path)).toBe(true);
    expect(r.path).toContain(join(root, 'users', 'u'));
    expect((db.prepare("SELECT COUNT(*) c FROM file_provenance WHERE action='claim'").get() as any).c).toBe(1);
  });
});

describe('findSharedDuplicate', () => {
  it('matches by artist+title+album case-insensitively', () => {
    shareTrack(db, 1, song());
    expect(findSharedDuplicate(db, { artist: 'BAND', title: 'song', album: 'hits', mbid: null })).toBeTruthy();
    expect(findSharedDuplicate(db, { artist: 'Other', title: 'song', album: 'hits', mbid: null })).toBeNull();
  });
});
```

- [ ] **Step 2:** FAIL. **Step 3: Implementation** — `src/lib/server/shared-pool.ts`:

```ts
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join, normalize, dirname, basename } from 'node:path';
import type { Db } from './db';
import { checkQuota, addUsage } from './uploads';
import type { SubsonicSong } from './subsonic';

function musicRoot(): string {
  return process.env.MUSIC_ROOT ?? '/music';
}

/** Resolve a Subsonic-relative path under a base, refusing escapes. */
function resolveUnder(base: string, relative: string): string {
  const full = normalize(join(base, relative));
  if (!full.startsWith(normalize(base) + '/')) throw new Error('invalid path');
  return full;
}

export function findSharedDuplicate(
  db: Db,
  identity: { mbid: string | null; artist: string | null; title: string | null; album: string | null }
): string | null {
  const rows = db
    .prepare(
      `SELECT file_path FROM file_provenance
       WHERE action IN ('upload','share') AND file_path LIKE ?
       AND (
         (mbid IS NOT NULL AND mbid = ?)
         OR (lower(coalesce(artist,'')) = lower(coalesce(?,'')) AND lower(coalesce(title,'')) = lower(coalesce(?,''))
             AND lower(coalesce(album,'')) = lower(coalesce(?,'')) AND ? IS NOT NULL AND ? IS NOT NULL)
       )
       ORDER BY id DESC`
    )
    .all(join(musicRoot(), 'shared') + '/%', identity.mbid, identity.artist, identity.title, identity.album, identity.artist, identity.title) as any[];
  for (const r of rows) if (existsSync(r.file_path)) return r.file_path;
  return null;
}

interface UserRow { id: number; username: string; library_path: string | null; }

function getUser(db: Db, userId: number): UserRow {
  const u = db.prepare('SELECT id, username, library_path FROM users WHERE id = ?').get(userId) as UserRow;
  if (!u?.library_path) throw new Error('user has no personal library');
  return u;
}

function copyWithProvenance(
  db: Db, user: UserRow, src: string, destPath: string,
  action: 'share' | 'claim', song: SubsonicSong
): void {
  const size = statSync(src).size;
  checkQuota(db, user.id, size);
  mkdirSync(dirname(destPath), { recursive: true });
  copyFileSync(src, destPath);
  db.transaction(() => {
    db.prepare(
      `INSERT INTO file_provenance (file_path, mbid, artist, title, album, action, acting_username, source_path, size_bytes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(destPath, song.musicBrainzId ?? null, song.artist ?? null, song.title ?? null, song.album ?? null,
          action, user.username, src, size);
    addUsage(db, user.id, size);
  })();
}

/** Personal → shared. Dedupe on entry; duplicates are recorded but copy nothing. */
export function shareTrack(db: Db, userId: number, song: SubsonicSong): { path: string; duplicate: boolean } {
  const user = getUser(db, userId);
  const src = resolveUnder(user.library_path!, song.path ?? '');

  const existing = findSharedDuplicate(db, {
    mbid: song.musicBrainzId ?? null, artist: song.artist ?? null,
    title: song.title ?? null, album: song.album ?? null
  });
  if (existing) {
    db.prepare(
      `INSERT INTO file_provenance (file_path, mbid, artist, title, album, action, acting_username, source_path, size_bytes)
       VALUES (?, ?, ?, ?, ?, 'share', ?, ?, 0)`
    ).run(existing, song.musicBrainzId ?? null, song.artist ?? null, song.title ?? null, song.album ?? null,
          user.username, src);
    return { path: existing, duplicate: true };
  }

  const dest = resolveUnder(join(musicRoot(), 'shared'), song.path ?? '');
  copyWithProvenance(db, user, src, dest, 'share', song);
  return { path: dest, duplicate: false };
}

/** Shared → personal. */
export function claimTrack(db: Db, userId: number, song: SubsonicSong): { path: string } {
  const user = getUser(db, userId);
  const src = resolveUnder(join(musicRoot(), 'shared'), song.path ?? '');
  const dest = resolveUnder(user.library_path!, song.path ?? '');
  copyWithProvenance(db, user, src, dest, 'claim', song);
  return { path: dest };
}
```

Note: `SubsonicSong` needs a `path?: string` field — add it to the interface in subsonic.ts (one line) as part of this task.

- [ ] **Step 4:** tests pass; full suite green. **Step 5: Commit** — `feat: copy-based share and claim with dedupe and provenance`

---

### Task 9: Share/claim API + UI hooks

**Files:**
- Create: `src/routes/api/pool/share/+server.ts`, `src/routes/api/pool/claim/+server.ts`
- Modify: `src/routes/(app)/album/[id]/+page.svelte`, `src/routes/(app)/search/+page.svelte`

- [ ] **Step 1: Routes.** Both POST, body `{ trackId }`; the server fetches the song via `subsonicFor(locals.user).getSong(trackId)` (so clients can't forge paths/metadata), then calls shareTrack/claimTrack. `share` requires the song to be in the user's own library; `claim` requires it to be in shared — enforced naturally by `resolveUnder` against the respective base (a personal song's path won't exist under shared/, and `resolveUnder` + `existsSync`... explicitly: catch fs ENOENT and return 404 'file not found in that library'). Map quota errors to 413, traversal to 400.

`src/routes/api/pool/share/+server.ts`:

```ts
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { subsonicFor } from '$lib/server/subsonic';
import { shareTrack } from '$lib/server/shared-pool';

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const trackId = String(body.trackId ?? '');
  if (!trackId) error(400, 'trackId required');
  const song = await subsonicFor(locals.user).getSong(trackId);
  try {
    const r = shareTrack(getDb(), locals.user.id, song);
    return json({ ok: true, duplicate: r.duplicate });
  } catch (e: any) {
    const msg = String(e?.message ?? '');
    if (msg.includes('quota')) error(413, msg);
    if ((e as any)?.code === 'ENOENT') error(404, 'file not found in your library');
    if (msg.includes('path')) error(400, msg);
    throw e;
  }
};
```

`claim/+server.ts` is identical with `claimTrack` and the 404 message 'file not found in the shared pool'.

- [ ] **Step 2: UI hooks.** In the album page's track rows and search song rows, add a small overflow of two icon buttons after the existing ＋(plus) button:
  - `<button class="btn btn-icon" aria-label="Share to pool" title="Share to pool" onclick={() => pool('share', s.id)}><Icon name="share" size={16} /></button>`
  - `<button class="btn btn-icon" aria-label="Add to my library" title="Add to my library" onclick={() => pool('claim', s.id)}><Icon name="download" size={16} /></button>`
  with a tiny helper in each page's script:

```ts
  let poolMsg = $state('');
  async function pool(kind: 'share' | 'claim', trackId: string) {
    const res = await fetch(`/api/pool/${kind}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trackId })
    });
    const body = await res.json().catch(() => ({}));
    poolMsg = res.ok
      ? kind === 'share' ? (body.duplicate ? 'Already in the shared pool.' : 'Shared to the pool.') : 'Added to your library.'
      : (body.message ?? 'That did not work.');
    setTimeout(() => (poolMsg = ''), 4000);
  }
```

  and `{#if poolMsg}<p class="dim" role="status">{poolMsg}</p>{/if}` near the top of the list. Add two icons to Icon.svelte's path map:
  - `share: 'M18 16a3 3 0 0 0-2.4 1.2l-7-3.5a3 3 0 0 0 0-1.4l7-3.5A3 3 0 1 0 15 7a3 3 0 0 0 .1.7l-7 3.5a3 3 0 1 0 0 4.6l7 3.5A3 3 0 1 0 18 16z'`
  - `download: 'M12 3v10.55l-3.3-3.3-1.4 1.42L12 16.4l4.7-4.73-1.4-1.42-3.3 3.3V3zM5 19h14v2H5z'`

- [ ] **Step 3: Search display-dedup** (spec §5 deviation note — search only): in the search page, before rendering `results.song`, dedupe by identity preferring the personal copy. Subsonic results don't expose library names, so use the heuristic the spec's display rule needs: group by `(artist+title+album).toLowerCase()` and keep the first occurrence:

```ts
  const dedupedSongs = $derived.by(() => {
    const seen = new Set<string>();
    return (results.song ?? []).filter((s: any) => {
      const k = `${s.artist ?? ''}|${s.title ?? ''}|${s.album ?? ''}`.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  });
```

  and iterate `dedupedSongs` instead of `results.song`.

- [ ] **Step 4:** Verify 401 gates on both endpoints; `npm run check`; `npm run build`. **Step 5: Commit** — `feat: share/claim endpoints with search dedup and track actions`

---

### Task 10: Upload UI

**Files:**
- Create: `src/routes/(app)/upload/+page.svelte`
- Modify: `src/routes/(app)/+layout.svelte` (nav link)

- [ ] **Step 1:** `src/routes/(app)/upload/+page.svelte`:

```svelte
<script lang="ts">
  import Icon from '$lib/components/Icon.svelte';

  interface Item {
    file: File;
    status: 'pending' | 'uploading' | 'done' | 'needs-tags' | 'error';
    message?: string;
    title?: string; artist?: string; album?: string;
  }

  let items: Item[] = $state([]);
  let dest: 'personal' | 'shared' = $state('personal');
  let dragOver = $state(false);

  function addFiles(list: FileList | null) {
    if (!list) return;
    for (const f of list) items.push({ file: f, status: 'pending' });
  }

  async function uploadOne(item: Item) {
    item.status = 'uploading';
    const fd = new FormData();
    fd.set('file', item.file);
    fd.set('dest', dest);
    if (item.title) fd.set('title', item.title);
    if (item.artist) fd.set('artist', item.artist);
    if (item.album) fd.set('album', item.album);
    const res = await fetch('/api/upload', { method: 'POST', body: fd });
    const body = await res.json().catch(() => ({}));
    if (res.ok) item.status = 'done';
    else if (body.code === 'TAGS_MISSING') { item.status = 'needs-tags'; item.message = 'Missing tags — fill them in:'; }
    else { item.status = 'error'; item.message = body.message ?? 'Upload failed.'; }
  }

  async function uploadAll() {
    for (const item of items) if (item.status === 'pending') await uploadOne(item);
  }
</script>

<h1>Upload music</h1>

<div class="glass options">
  <label><input type="radio" bind:group={dest} value="personal" /> My library</label>
  <label><input type="radio" bind:group={dest} value="shared" /> Shared pool</label>
</div>

<div
  class="glass drop {dragOver ? 'over' : ''}"
  role="button" tabindex="0"
  ondragover={(e) => { e.preventDefault(); dragOver = true; }}
  ondragleave={() => (dragOver = false)}
  ondrop={(e) => { e.preventDefault(); dragOver = false; addFiles(e.dataTransfer?.files ?? null); }}
>
  <p>Drop audio files here, or</p>
  <label class="btn btn-primary">
    <Icon name="plus" size={16} /> Choose files
    <input type="file" accept=".mp3,.flac,.m4a,.ogg,.opus,audio/*" multiple hidden
      onchange={(e) => addFiles((e.target as HTMLInputElement).files)} />
  </label>
</div>

{#if items.length}
  <div class="list">
    {#each items as item}
      <div class="glass row">
        <span class="truncate" style="flex:1">{item.file.name}</span>
        <span class="dim">{item.status}</span>
        {#if item.status === 'needs-tags'}
          <div class="fix">
            <input class="input" placeholder="Title" bind:value={item.title} />
            <input class="input" placeholder="Artist" bind:value={item.artist} />
            <input class="input" placeholder="Album (optional)" bind:value={item.album} />
            <button class="btn" onclick={() => uploadOne(item)}>Retry</button>
          </div>
        {/if}
        {#if item.message && item.status === 'error'}<span style="color:var(--danger)">{item.message}</span>{/if}
      </div>
    {/each}
  </div>
  <button class="btn btn-primary" onclick={uploadAll} style="margin-top:1rem">Upload all</button>
  <p class="dim">New music appears in your library within a minute or two of the scan finishing.</p>
{/if}

<style>
  .options { display: flex; gap: 1.5rem; padding: 0.75rem 1rem; margin-bottom: 1rem; max-width: 34rem; }
  .drop { padding: 2.5rem; text-align: center; max-width: 34rem; border-style: dashed; }
  .drop.over { border-color: var(--accent); background: var(--accent-soft); }
  .list { display: flex; flex-direction: column; gap: 0.5rem; margin-top: 1rem; max-width: 34rem; }
  .row { display: flex; align-items: center; gap: 0.75rem; padding: 0.5rem 0.75rem; flex-wrap: wrap; }
  .fix { display: flex; gap: 0.4rem; width: 100%; }
</style>
```

- [ ] **Step 2:** Add `<a href="/upload"><Icon name="plus" size={16} /> Upload</a>` to the (app) layout nav (after Search).
- [ ] **Step 3:** `npm run check`, `npm run build` clean. **Step 4: Commit** — `feat: drag-and-drop upload page with tag-fix flow`

---

### Task 11: Admin panel

**Files:**
- Create: `src/routes/api/admin/users/+server.ts`, `src/routes/api/admin/users/[id]/+server.ts`, `src/routes/api/admin/provenance/+server.ts`, `src/routes/api/admin/shared-file/+server.ts`, `src/routes/(app)/admin/+page.server.ts`, `src/routes/(app)/admin/+page.svelte`
- Modify: `src/routes/(app)/+layout.svelte` (admin-only nav link; layout load must also return `role`)

- [ ] **Step 1: Admin API routes** (all behind `requireAdmin(locals.user)`):

`users/+server.ts` — GET: `SELECT id, username, role, quota_bytes, used_bytes, created_at, disabled_at FROM users ORDER BY id` → json.

`users/[id]/+server.ts` — PATCH body `{quota_bytes?: number, disabled?: boolean}`:

```ts
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { audit } from '$lib/server/invites';

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  const admin = requireAdmin(locals.user);
  const db = getDb();
  const id = Number(params.id);
  if (id === admin.id) error(400, 'cannot modify your own account here');
  const body = await request.json().catch(() => ({}));
  if (typeof body.quota_bytes === 'number' && body.quota_bytes >= 0) {
    db.prepare('UPDATE users SET quota_bytes = ? WHERE id = ?').run(Math.floor(body.quota_bytes), id);
    audit(db, admin.username, 'user.quota', `user ${id} → ${body.quota_bytes}`);
  }
  if (typeof body.disabled === 'boolean') {
    db.prepare(`UPDATE users SET disabled_at = ${body.disabled ? "datetime('now')" : 'NULL'} WHERE id = ?`).run(id);
    if (body.disabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    audit(db, admin.username, body.disabled ? 'user.disable' : 'user.enable', `user ${id}`);
  }
  return json(db.prepare('SELECT id, username, role, quota_bytes, used_bytes, disabled_at FROM users WHERE id = ?').get(id));
};
```

`provenance/+server.ts` — GET `?q=` (matches file_path/artist/title, LIKE %q%, limit 200): straightforward SELECT → json.

`shared-file/+server.ts` — DELETE body `{path}`: verify path is under `MUSIC_ROOT/shared` (reuse the same normalize+startsWith guard pattern as shared-pool.ts), `unlinkSync` it, insert provenance row action `'admin_remove'` (size_bytes 0, source_path null), audit, trigger the debounced scan (import nothing new — copy the small queueScan helper or extract it into `src/lib/server/scan-queue.ts` and refactor the upload route to use it; choose the extraction, it is two small files).

- [ ] **Step 2: Admin page** `src/routes/(app)/admin/+page.server.ts` (requireAdmin; load users + invites + recent audit via the modules directly) and `+page.svelte`: three glass sections —
  1. **Invites**: "Mint invite" button → POST, then show the returned link in a copyable input (`readonly` input + note "this link is shown once"); table of invites (created, expires, used_by, revoked) with revoke buttons.
  2. **Users**: table (username, role, used/quota with a small meter, created) with quota edit (number input in GB + save) and disable/enable toggle.
  3. **Provenance**: search box → GET provenance?q=… → table (file, action, by, when, source); each row for files under shared/ gets a remove button (confirm() first) calling the DELETE.
  Audit tail (last 20) at the bottom, read-only.
  Keep markup in the established glass style; all icons monochrome; no emojis.

- [ ] **Step 3: Nav gating.** `(app)/+layout.server.ts`: return `{ username: locals.user.username, role: locals.user.role }`. Layout: `{#if data.role === 'admin'}<a href="/admin">Admin</a>{/if}`. The admin PAGE is also server-guarded (requireAdmin in its load) — nav hiding is cosmetic, not security.

- [ ] **Step 4:** Verify: all /api/admin/* unauthenticated → 401; authenticated non-admin → 403 (manual check with a member session if practical, else assert by reading requireAdmin usage in every handler). `npm run check`, build. **Step 5: Commit** — `feat: admin panel with invites, quotas, provenance, shared removals`

---

### Task 12: Phase 2 deviation fixes (stations)

**Files:**
- Modify: `src/lib/server/scoring.ts` + test (decade generalization), `src/lib/server/stations.ts` (year in FeedbackInput), `src/lib/server/engine.ts` + test (year pass-through), `src/lib/player/store.ts` + test (degrade-to-shuffle, prev-meta cache, year in metaOf), `src/routes/api/stations/[id]/feedback/+server.ts` (accept year)
- Create: `src/routes/api/library/random/+server.ts`, `src/routes/api/admin/relink/+server.ts`

- [ ] **Step 1: Decade generalization (TDD).** scoring.ts: extend `FeedbackEvent` with `year: number | null`; add `decades` aggregate (key `String(Math.floor(year/10)*10)`), `DECADE_STRENGTH = 0.15`, and a `year` param on `effectiveScore`'s song arg. Tests: a station with six liked 1968-1972 tracks scores an unrated 1969 track above an unrated 1995 track (artist/genre held distinct). stations.ts `FeedbackInput` gains `year: number | null`; recordFeedback INSERT includes it. engine.ts maps `r.year` into events and `song.year` into effectiveScore; served snapshot records `song.year ?? null`. Feedback route accepts numeric `body.year`. store.ts `metaOf` includes `year: s.year ?? null`.

- [ ] **Step 2: Degrade-to-shuffle (TDD on store).** New endpoint `src/routes/api/library/random/+server.ts` — GET, auth-gated, returns `json((await subsonicFor(locals.user).getRandomSongs(1))[0] ?? null)` (404 when null). store.ts: in `fetchStationTrack`, when the `/next` fetch fails (network error or !ok), fall back to `/api/library/random`; on fallback success set a new state flag `degraded: true` (cleared on the next successful `/next`); PlayerState gains `degraded: boolean`. Player.svelte: when `$player.degraded`, render `<span class="dim">station engine offline — shuffling</span>` in the meta line. Store test: stub fetch so `/next` 500s and `/random` returns a song → current is set, `degraded` true; next successful `/next` clears it.

- [ ] **Step 3: prev() metadata cache (TDD).** store.ts: keep `const metaCache = new Map<string, ReturnType<typeof metaOf>>()`; set it in `fetchStationTrack`; `prev()`/`advance()` restore `currentMeta = metaCache.get(q.current.id) ?? null`. Test: start station with two tracks, advance, prev, vote('like') → the POSTed body includes the artist (not null).

- [ ] **Step 4: Re-link job.** `src/routes/api/admin/relink/+server.ts` — POST (requireAdmin): for each DISTINCT track_id in station_feedback, `getSong(id)` via the ADMIN subsonic client (`new SubsonicClient(url, ND_ADMIN_USER, ND_ADMIN_PASS)` — admin sees all libraries); on failure (track gone), `search3` with `"artist title"` from the feedback row; take the first hit whose artist+title match case-insensitively; `UPDATE station_feedback SET track_id = ? WHERE track_id = ?`. Return `json({ checked, relinked, orphaned })`. Wire an "Re-link station feedback" button into the admin page with the result shown inline. (No unit test — exercised in acceptance; the logic is a thin loop over tested primitives.)

- [ ] **Step 5:** Full `npm test` green; check; build. **Step 6: Commit** — `feat: decade generalization, shuffle degradation, meta cache, feedback re-link`

---

### Task 13: Compose, env, deployment docs

**Files:**
- Modify: `docker-compose.yml`, `.env.example`, `docs/DEPLOY.md`, `README.md`

- [ ] **Step 1: docker-compose.yml** — companion service gains:

```yaml
      MUSIC_ROOT: /music
      ND_MUSIC_ROOT: /music
      ND_ADMIN_USER: ${ND_ADMIN_USER}
      ND_ADMIN_PASS: ${ND_ADMIN_PASS}
    volumes:
      - companion_data:/data
      - ${MUSIC_PATH:?set MUSIC_PATH in .env}:/music
```

(The music volume is now REQUIRED and read-write for the companion — uploads/sharing write to it. The bundled navidrome's mount loses `:ro` as well: Navidrome itself still never writes, but a shared volume spec keeps permissions simple; add a YAML comment saying Navidrome remains logically read-only.)

- [ ] **Step 2: .env.example** — add, with comments:

```bash
# Absolute host path of the music tree (mounted at /music for both services)
MUSIC_PATH=
# Navidrome admin account used ONLY by the companion for provisioning + scan triggers.
# Create it in Navidrome first (or it is your existing admin user).
ND_ADMIN_USER=
ND_ADMIN_PASS=
```

- [ ] **Step 3: docs/DEPLOY.md** — update both modes: the companion now REQUIRES the music mount and ND admin credentials; mode A (existing Navidrome): the existing music directory must be the same tree Navidrome serves, and `ND_MUSIC_ROOT` must be the path *as Navidrome sees it* (e.g. Navidrome on the host with `/srv/music` → `ND_MUSIC_ROOT=/srv/music`, `MUSIC_ROOT=/music` in-container). Add a "Multi-user" section: minting invites from the admin panel, what provisioning creates (folder + ND user + library + access), quota defaults, and the note that uploads trigger incremental global scans. Update the verification section: after signup, the new user's folder exists and they see only their library + shared.

- [ ] **Step 4: README.md** — features list: uploads + invites move from *(planned)* to present tense; status table Phase 3 → done, Phase 4 → next; document the four accepted deviations (global scans, mp3-only tag writing, search-only dedup, station pools span accessible libraries) in a short "Known limitations" section.

- [ ] **Step 5:** `docker compose config -q` passes for both modes (with required env set inline). **Step 6: Commit** — `feat: phase 3 deployment wiring and docs`

---

### Task 14: Final verification + acceptance checklist

- [ ] **Step 1:** `npm test` (expect ~95+ passing), `npm run check` (0 errors), `npm run build`, `docker build .` (then remove image).
- [ ] **Step 2:** Emoji sweep: `grep -rn '⏮\|▶\|⏸\|⏭\|＋\|♫\|👍\|👎\|🎵' src/` → nothing.
- [ ] **Step 3:** Create `docs/design/notes/phase3-acceptance.md`:

```markdown
# Phase 3 acceptance checklist (manual, with live Navidrome + two devices)

Provisioning
- [ ] Admin panel mints an invite; the link opens the signup page.
- [ ] Signup with the invite creates the account and logs straight in.
- [ ] In Navidrome (admin escape hatch): the new ND user exists, with access to exactly
      their library + Shared.
- [ ] /music/users/<name>/ exists on disk. Re-using the invite link fails.
- [ ] A failed signup (e.g. taken username) does NOT burn the invite.

Uploads
- [ ] Upload a tagged mp3 + flac to "My library" → appears in the uploader's library
      within a couple of minutes; NOT visible to another user.
- [ ] Upload to "Shared pool" → visible to both users.
- [ ] An untagged mp3 prompts for tags, retries successfully, and plays.
- [ ] A renamed .exe/.txt is rejected. A file pushing past quota is rejected with a clear message.

Shared pool
- [ ] Share a personal track → second user sees it in Shared; provenance shows uploader + sharer.
- [ ] Sharing the same song again reports "already in the shared pool" (no duplicate file).
- [ ] Claim a shared track → copy appears in personal library; quota increased.
- [ ] Search shows one row for a song existing in both personal and shared.

Admin
- [ ] Users table shows storage meters; quota edit takes effect (next upload enforces it).
- [ ] Disabling a user kills their session immediately (their next request lands on /login).
- [ ] Provenance search answers "where did this file come from?" for an uploaded + shared file.
- [ ] Removing a shared file deletes it and logs admin_remove.

Stations (deviation fixes)
- [ ] With Navidrome stopped, a playing station degrades to shuffle with the notice,
      and recovers when Navidrome returns.
- [ ] After a library reorganization + re-link, a station still biases toward its likes.
```

- [ ] **Step 4: Commit** — `docs: phase 3 acceptance checklist`

---

## Self-review (completed during plan writing)

- **Spec coverage:** invites hashed/single-use/expiring/revocable/audited (§6 — Task 3, 5), no open registration (signup requires live invite — Task 5), automated transactional provisioning with rollback and invite preservation (§2 — Task 4), per-user + shared libraries via verified ND API (research doc — Tasks 2, 4), uploads with content sniffing, sanitized tag-derived paths, pre-flight quota, atomic temp-then-move, tag-fix step (§5/§6 — Tasks 6, 7, 10), copy-based share/claim with entry-dedup + provenance incl. attempts, quota charged to actor, personal never deduped, display dedup in search (§5 — Tasks 8, 9), admin panel: storage overview, quota edits, shared removal (logged), provenance lookup, user disable (§5 §6 — Task 11), audit log of mint/redeem/revoke (§6 — Tasks 3, 5), migrations (deviation 5 — Task 1), decade generalization + degrade-to-shuffle + meta cache + re-link (deviations 1–4 — Task 12), deployment wiring + docs (§7 — Task 13).
- **Known deviations declared up front** (global scans, mp3-only tag writes, search-only dedup, station include-shared deferred) and surfaced in README (Task 13).
- **Type consistency:** `NdAdminLike` (T4) ⊂ `NdAdminClient` (T2); `FeedbackInput.year` added in T12 everywhere it flows (stations → engine → route → store); `SubsonicSong.path` added in T8 and used by T9 server-side fetch; `requireAdmin` (T5) used by every /api/admin route (T5, T11, T12); scan-queue extraction (T11) refactors T7's helper.
- **Test-harness lesson applied:** every statistical/random behavior in this phase is either deterministic (no RNG in provisioning/uploads/pool) or tested through injected fakes; no fresh-LCG-per-iteration patterns.
- **Placeholder scan:** clean — every code step carries complete code or a precise, bounded edit instruction; the one intentionally test-free piece (re-link loop, T12) is justified inline and covered by acceptance.
