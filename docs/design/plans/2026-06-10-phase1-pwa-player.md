# Phase 1: PWA Player Foundation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A SvelteKit PWA music player (login, browse, search, queue, streaming with iOS lock-screen controls) backed by a Node companion server that proxies a stock Navidrome instance, deployable via Docker Compose with Caddy.

**Architecture:** Single SvelteKit app (Node adapter) = frontend PWA + backend API. Backend holds SQLite (users, sessions), authenticates browsers with cookie sessions, and talks to Navidrome over the Subsonic API using per-user paired credentials (encrypted at rest). Audio streams browser → companion proxy → Navidrome; Navidrome is never publicly exposed. See spec: `docs/design/specs/2026-06-10-music-system-design.md`.

**Tech Stack:** SvelteKit 2 / Svelte 5, TypeScript, better-sqlite3, argon2, Vitest, Docker Compose, Caddy, Navidrome (pinned).

**Conventions for this codebase (read first):**
- Server-only code lives in `src/lib/server/`. Core modules read config from `process.env` (NOT SvelteKit's `$env`) so they also run under plain Node scripts and Vitest.
- Every server module takes its dependencies (db handle, key) as explicit parameters where practical; thin route handlers wire them up.
- Tests are colocated: `src/lib/server/foo.ts` → `src/lib/server/foo.test.ts`. Run with `npm test`.
- Subsonic responses: every call returns JSON under `['subsonic-response']`; `status: 'failed'` carries `error: { code, message }`.
- Required env vars (see `.env.example`, Task 1): `DATABASE_PATH`, `SECRET_KEY` (64 hex chars = 32 bytes), `NAVIDROME_URL`, `ORIGIN`.

---

### Task 1: Project scaffold

**Files:**
- Create: `package.json`, `svelte.config.js`, `vite.config.ts`, `tsconfig.json`, `src/app.html`, `src/app.d.ts`, `.env.example`, `.gitignore`, `src/routes/+layout.svelte`, `src/routes/+page.svelte`

- [ ] **Step 1: Create package.json**

```json
{
  "name": "navidrome-mod-companion",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite dev",
    "build": "vite build",
    "preview": "vite preview",
    "test": "vitest run",
    "check": "svelte-check --tsconfig ./tsconfig.json"
  }
}
```

- [ ] **Step 2: Install dependencies**

```bash
npm i -D @sveltejs/kit@latest svelte@latest vite@latest @sveltejs/vite-plugin-svelte@latest @sveltejs/adapter-node@latest svelte-check@latest typescript@latest vitest@latest @types/better-sqlite3@latest
npm i better-sqlite3 argon2
```

Expected: installs without errors (argon2 and better-sqlite3 ship prebuilt binaries for linux x64).

- [ ] **Step 3: Create config files**

`svelte.config.js`:
```js
import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

export default {
  preprocess: vitePreprocess(),
  kit: { adapter: adapter() }
};
```

`vite.config.ts`:
```ts
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [sveltekit()],
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node'
  }
});
```

`tsconfig.json`:
```json
{
  "extends": "./.svelte-kit/tsconfig.json",
  "compilerOptions": {
    "strict": true,
    "moduleResolution": "bundler"
  }
}
```

- [ ] **Step 4: Create app shell**

`src/app.html`:
```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#16161d" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="apple-touch-icon" href="/icons/icon-192.png" />
    %sveltekit.head%
  </head>
  <body data-sveltekit-preload-data="hover" style="margin:0;background:#16161d;color:#eee;font-family:system-ui,sans-serif">
    <div>%sveltekit.body%</div>
  </body>
</html>
```

`src/app.d.ts`:
```ts
import type { SessionUser } from '$lib/server/auth';

declare global {
  namespace App {
    interface Locals {
      user: SessionUser | null;
    }
  }
}

export {};
```

`src/routes/+layout.svelte`:
```svelte
<script lang="ts">
  let { children } = $props();
</script>

{@render children()}
```

`src/routes/+page.svelte`:
```svelte
<h1>flipside</h1>
```

- [ ] **Step 5: Create .env.example and .gitignore**

`.env.example`:
```bash
# Path to the companion's SQLite database file
DATABASE_PATH=./data/companion.db
# 32-byte hex key for encrypting paired Navidrome passwords. Generate: openssl rand -hex 32
SECRET_KEY=
# Where the companion reaches Navidrome (internal address, never public)
NAVIDROME_URL=http://localhost:4533
# Public origin of the companion (needed for form actions in production)
ORIGIN=http://localhost:3000
```

`.gitignore`:
```
node_modules/
.svelte-kit/
build/
data/
.env
```

- [ ] **Step 6: Verify dev server boots**

Run: `npm run dev -- --port 5173 & sleep 5 && curl -s http://localhost:5173 | grep flipside && kill %1`
Expected: prints the `<h1>` line containing `flipside`.

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "chore: scaffold SvelteKit companion app"
```

---

### Task 2: Database module

**Files:**
- Create: `src/lib/server/db.ts`
- Test: `src/lib/server/db.test.ts`

- [ ] **Step 1: Write the failing test**

`src/lib/server/db.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { openDb } from './db';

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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- db.test`
Expected: FAIL — cannot find module './db'.

- [ ] **Step 3: Write implementation**

`src/lib/server/db.ts`:
```ts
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
`;

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

let singleton: Db | null = null;

/** App-wide handle; path from DATABASE_PATH env. Tests use openDb(':memory:') directly. */
export function getDb(): Db {
  if (!singleton) singleton = openDb(process.env.DATABASE_PATH ?? './data/companion.db');
  return singleton;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- db.test`
Expected: 2 passed.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/db.ts src/lib/server/db.test.ts
git commit -m "feat: sqlite module with users and sessions schema"
```

---

### Task 3: Secret encryption module

Encrypts paired Navidrome passwords at rest (spec §6). AES-256-GCM, key from `SECRET_KEY` env (hex), output format base64(iv ‖ authTag ‖ ciphertext).

**Files:**
- Create: `src/lib/server/crypto.ts`
- Test: `src/lib/server/crypto.test.ts`

- [ ] **Step 1: Write the failing test**

`src/lib/server/crypto.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { encryptSecret, decryptSecret } from './crypto';

const KEY = 'a'.repeat(64); // 32 bytes hex

describe('secret encryption', () => {
  it('round-trips a value', () => {
    const enc = encryptSecret('hunter2', KEY);
    expect(enc).not.toContain('hunter2');
    expect(decryptSecret(enc, KEY)).toBe('hunter2');
  });

  it('produces different ciphertexts for same input (random IV)', () => {
    expect(encryptSecret('x', KEY)).not.toBe(encryptSecret('x', KEY));
  });

  it('rejects tampered ciphertext', () => {
    const enc = encryptSecret('x', KEY);
    const buf = Buffer.from(enc, 'base64');
    buf[buf.length - 1] ^= 0xff;
    expect(() => decryptSecret(buf.toString('base64'), KEY)).toThrow();
  });

  it('rejects a bad key length', () => {
    expect(() => encryptSecret('x', 'deadbeef')).toThrow(/SECRET_KEY/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- crypto.test`
Expected: FAIL — cannot find module './crypto'.

- [ ] **Step 3: Write implementation**

`src/lib/server/crypto.ts`:
```ts
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function keyBuf(hexKey: string): Buffer {
  const k = Buffer.from(hexKey, 'hex');
  if (k.length !== 32) throw new Error('SECRET_KEY must be 64 hex chars (32 bytes)');
  return k;
}

export function encryptSecret(plain: string, hexKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBuf(hexKey), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
}

export function decryptSecret(encoded: string, hexKey: string): string {
  const buf = Buffer.from(encoded, 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ct = buf.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', keyBuf(hexKey), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

export function secretKey(): string {
  const k = process.env.SECRET_KEY;
  if (!k) throw new Error('SECRET_KEY env var is required');
  return k;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- crypto.test`
Expected: 4 passed.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/crypto.ts src/lib/server/crypto.test.ts
git commit -m "feat: aes-256-gcm secret encryption for paired credentials"
```

---

### Task 4: Auth module (passwords + sessions)

**Files:**
- Create: `src/lib/server/auth.ts`
- Test: `src/lib/server/auth.test.ts`

- [ ] **Step 1: Write the failing test**

`src/lib/server/auth.test.ts`:
```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from './db';
import {
  hashPassword, verifyPassword,
  createUser, createSession, validateSession, destroySession
} from './auth';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- auth.test`
Expected: FAIL — cannot find module './auth'.

- [ ] **Step 3: Write implementation**

`src/lib/server/auth.ts`:
```ts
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

const SESSION_DAYS = 30;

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
  return db.prepare('SELECT * FROM users WHERE username = ? AND disabled_at IS NULL').get(username) as
    | { id: number; username: string; password_hash: string; role: 'admin' | 'member' }
    | undefined;
}

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createSession(db: Db, userId: number, device: string | null): string {
  const token = randomBytes(32).toString('hex');
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, device, expires_at)
     VALUES (?, ?, ?, datetime('now', '+${SESSION_DAYS} days'))`
  ).run(tokenHash(token), userId, device);
  return token;
}

export function validateSession(db: Db, token: string): SessionUser | null {
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.role, u.nav_user, u.nav_password_enc, s.id AS session_id
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.disabled_at IS NULL`
    )
    .get(tokenHash(token)) as any;
  if (!row) return null;
  db.prepare("UPDATE sessions SET last_seen_at = datetime('now') WHERE id = ?").run(row.session_id);
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    navUser: row.nav_user,
    navPasswordEnc: row.nav_password_enc
  };
}

export function destroySession(db: Db, token: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- auth.test`
Expected: 4 passed.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/auth.ts src/lib/server/auth.test.ts
git commit -m "feat: argon2 passwords and cookie session backend"
```

---

### Task 5: Login rate limiter

In-memory sliding window: max 5 failed attempts per key per 15 minutes (spec §6). Key = `ip|username`.

**Files:**
- Create: `src/lib/server/rate-limit.ts`
- Test: `src/lib/server/rate-limit.test.ts`

- [ ] **Step 1: Write the failing test**

`src/lib/server/rate-limit.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { RateLimiter } from './rate-limit';

describe('RateLimiter', () => {
  it('allows up to max attempts then blocks', () => {
    const rl = new RateLimiter(3, 60_000);
    expect(rl.allowed('k')).toBe(true);
    rl.recordFailure('k');
    rl.recordFailure('k');
    rl.recordFailure('k');
    expect(rl.allowed('k')).toBe(false);
    expect(rl.allowed('other')).toBe(true);
  });

  it('forgets attempts outside the window', () => {
    let now = 0;
    const rl = new RateLimiter(1, 1000, () => now);
    rl.recordFailure('k');
    expect(rl.allowed('k')).toBe(false);
    now = 1500;
    expect(rl.allowed('k')).toBe(true);
  });

  it('clears on success', () => {
    const rl = new RateLimiter(1, 60_000);
    rl.recordFailure('k');
    rl.recordSuccess('k');
    expect(rl.allowed('k')).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- rate-limit.test`
Expected: FAIL — cannot find module './rate-limit'.

- [ ] **Step 3: Write implementation**

`src/lib/server/rate-limit.ts`:
```ts
export class RateLimiter {
  private attempts = new Map<string, number[]>();

  constructor(
    private max = 5,
    private windowMs = 15 * 60_000,
    private clock: () => number = Date.now
  ) {}

  private prune(key: string): number[] {
    const cutoff = this.clock() - this.windowMs;
    const list = (this.attempts.get(key) ?? []).filter((t) => t > cutoff);
    this.attempts.set(key, list);
    return list;
  }

  allowed(key: string): boolean {
    return this.prune(key).length < this.max;
  }

  recordFailure(key: string): void {
    this.prune(key).push(this.clock());
  }

  recordSuccess(key: string): void {
    this.attempts.delete(key);
  }
}

/** Shared instance for login attempts. */
export const loginLimiter = new RateLimiter();
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- rate-limit.test`
Expected: 3 passed.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/rate-limit.ts src/lib/server/rate-limit.test.ts
git commit -m "feat: sliding-window login rate limiter"
```

---

### Task 6: Subsonic client

Talks to Navidrome's Subsonic API. Auth per request: random salt + `token = md5(password + salt)` as query params `u`, `t`, `s`, `v=1.16.1`, `c=flipside`, `f=json`.

**Files:**
- Create: `src/lib/server/subsonic.ts`
- Test: `src/lib/server/subsonic.test.ts`

- [ ] **Step 1: Write the failing test**

`src/lib/server/subsonic.test.ts`:
```ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { SubsonicClient } from './subsonic';

function okBody(extra: object = {}) {
  return { 'subsonic-response': { status: 'ok', version: '1.16.1', ...extra } };
}

afterEach(() => vi.unstubAllGlobals());

describe('SubsonicClient', () => {
  it('signs requests with salted md5 token', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(okBody())));
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'parker', 'pw');
    await c.ping();
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.pathname).toBe('/rest/ping');
    expect(url.searchParams.get('u')).toBe('parker');
    const salt = url.searchParams.get('s')!;
    const expected = createHash('md5').update('pw' + salt).digest('hex');
    expect(url.searchParams.get('t')).toBe(expected);
    expect(url.searchParams.get('f')).toBe('json');
  });

  it('throws on subsonic-level failure', async () => {
    const body = {
      'subsonic-response': { status: 'failed', error: { code: 40, message: 'Wrong username or password' } }
    };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body))));
    const c = new SubsonicClient('http://nav:4533', 'p', 'bad');
    await expect(c.ping()).rejects.toThrow(/Wrong username/);
  });

  it('returns parsed payloads', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({ searchResult3: { song: [{ id: '1', title: 'A' }] } })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const r = await c.search('beatles');
    expect(r.song?.[0].title).toBe('A');
  });

  it('builds a signed stream URL', () => {
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const url = new URL(c.streamUrl('track-9'));
    expect(url.pathname).toBe('/rest/stream');
    expect(url.searchParams.get('id')).toBe('track-9');
    expect(url.searchParams.get('t')).toBeTruthy();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- subsonic.test`
Expected: FAIL — cannot find module './subsonic'.

- [ ] **Step 3: Write implementation**

`src/lib/server/subsonic.ts`:
```ts
import { createHash, randomBytes } from 'node:crypto';
import { decryptSecret, secretKey } from './crypto';
import type { SessionUser } from './auth';

export interface SubsonicSong {
  id: string;
  title: string;
  artist?: string;
  artistId?: string;
  album?: string;
  albumId?: string;
  duration?: number;
  coverArt?: string;
  track?: number;
}

export interface SubsonicAlbum {
  id: string;
  name: string;
  artist?: string;
  artistId?: string;
  coverArt?: string;
  songCount?: number;
  year?: number;
  song?: SubsonicSong[];
}

export interface SubsonicArtist {
  id: string;
  name: string;
  coverArt?: string;
  albumCount?: number;
  album?: SubsonicAlbum[];
}

export class SubsonicClient {
  constructor(
    private baseUrl: string,
    private user: string,
    private password: string
  ) {}

  private authParams(): URLSearchParams {
    const salt = randomBytes(8).toString('hex');
    const token = createHash('md5').update(this.password + salt).digest('hex');
    return new URLSearchParams({
      u: this.user, t: token, s: salt,
      v: '1.16.1', c: 'flipside', f: 'json'
    });
  }

  private url(endpoint: string, params: Record<string, string> = {}): string {
    const qs = this.authParams();
    for (const [k, v] of Object.entries(params)) qs.set(k, v);
    return `${this.baseUrl}/rest/${endpoint}?${qs}`;
  }

  private async call(endpoint: string, params: Record<string, string> = {}): Promise<any> {
    const res = await fetch(this.url(endpoint, params));
    if (!res.ok) throw new Error(`Navidrome HTTP ${res.status} on ${endpoint}`);
    const body = (await res.json())['subsonic-response'];
    if (body.status !== 'ok') {
      throw new Error(body.error?.message ?? `Subsonic error on ${endpoint}`);
    }
    return body;
  }

  async ping(): Promise<void> {
    await this.call('ping');
  }

  /** Artists grouped A-Z, flattened. */
  async getArtists(): Promise<SubsonicArtist[]> {
    const body = await this.call('getArtists');
    return (body.artists?.index ?? []).flatMap((ix: any) => ix.artist ?? []);
  }

  async getArtist(id: string): Promise<SubsonicArtist> {
    return (await this.call('getArtist', { id })).artist;
  }

  async getAlbum(id: string): Promise<SubsonicAlbum> {
    return (await this.call('getAlbum', { id })).album;
  }

  /** type: 'newest' | 'recent' | 'frequent' | 'random' | 'alphabeticalByName' */
  async getAlbumList(type: string, size = 40, offset = 0): Promise<SubsonicAlbum[]> {
    const body = await this.call('getAlbumList2', {
      type, size: String(size), offset: String(offset)
    });
    return body.albumList2?.album ?? [];
  }

  async search(query: string): Promise<{ artist?: SubsonicArtist[]; album?: SubsonicAlbum[]; song?: SubsonicSong[] }> {
    const body = await this.call('search3', {
      query, artistCount: '10', albumCount: '15', songCount: '30'
    });
    return body.searchResult3 ?? {};
  }

  streamUrl(id: string): string {
    return this.url('stream', { id });
  }

  coverArtUrl(id: string, size = 300): string {
    return this.url('getCoverArt', { id, size: String(size) });
  }
}

/** Build a client for the logged-in user's paired Navidrome account. */
export function subsonicFor(user: SessionUser): SubsonicClient {
  const base = process.env.NAVIDROME_URL ?? 'http://localhost:4533';
  return new SubsonicClient(base, user.navUser, decryptSecret(user.navPasswordEnc, secretKey()));
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- subsonic.test`
Expected: 4 passed.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/subsonic.ts src/lib/server/subsonic.test.ts
git commit -m "feat: subsonic client for navidrome with salted token auth"
```

---

### Task 7: Admin seed script

Phase 1 has no invites yet — the single user is created from env vars by a script. (The first-run setup wizard replaces this in Phase 4.)

**Files:**
- Create: `scripts/create-admin.js`

- [ ] **Step 1: Write the script**

The script is plain JS (it cannot import the app's TS sources) and intentionally duplicates the small schema/encryption pieces — the comments mark which app modules it must stay in sync with.

`scripts/create-admin.js`:
```js
// Usage:
//   ADMIN_USER=parker ADMIN_PASS=secret NAV_USER=parker NAV_PASS=navsecret \
//   node --env-file=.env scripts/create-admin.js
import Database from 'better-sqlite3';
import argon2 from 'argon2';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const { ADMIN_USER, ADMIN_PASS, NAV_USER, NAV_PASS, SECRET_KEY, DATABASE_PATH } = process.env;
for (const [k, v] of Object.entries({ ADMIN_USER, ADMIN_PASS, NAV_USER, NAV_PASS, SECRET_KEY })) {
  if (!v) { console.error(`Missing env var ${k}`); process.exit(1); }
}

// Must match src/lib/server/crypto.ts encryptSecret exactly.
function encryptSecret(plain, hexKey) {
  const key = Buffer.from(hexKey, 'hex');
  if (key.length !== 32) { console.error('SECRET_KEY must be 64 hex chars'); process.exit(1); }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
}

const path = DATABASE_PATH ?? './data/companion.db';
mkdirSync(dirname(path), { recursive: true });
const db = new Database(path);
db.pragma('journal_mode = WAL');
// Schema must match src/lib/server/db.ts (tables created on app boot; ensure here for first run).
db.exec(`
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
);`);

const hash = await argon2.hash(ADMIN_PASS);
db.prepare(
  `INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc)
   VALUES (?, ?, 'admin', ?, ?)`
).run(ADMIN_USER, hash, NAV_USER, encryptSecret(NAV_PASS, SECRET_KEY));
console.log(`Admin user '${ADMIN_USER}' created in ${path}`);
```

- [ ] **Step 2: Verify it runs**

Run (with `.env` filled in, against a throwaway db):
```bash
DATABASE_PATH=./data/test-seed.db ADMIN_USER=parker ADMIN_PASS=test NAV_USER=parker NAV_PASS=test \
  node --env-file=.env scripts/create-admin.js
rm ./data/test-seed.db*
```
Expected: prints `Admin user 'parker' created in ./data/test-seed.db`.

- [ ] **Step 3: Commit**

```bash
git add scripts/create-admin.js
git commit -m "feat: admin seed script for phase-1 single user"
```

---

### Task 8: Session middleware and auth guard

**Files:**
- Create: `src/hooks.server.ts`
- Create: `src/routes/(app)/+layout.server.ts`

- [ ] **Step 1: Write hooks**

`src/hooks.server.ts`:
```ts
import type { Handle } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { validateSession } from '$lib/server/auth';

export const handle: Handle = async ({ event, resolve }) => {
  const token = event.cookies.get('session');
  event.locals.user = token ? validateSession(getDb(), token) : null;
  return resolve(event);
};
```

- [ ] **Step 2: Write the (app) route-group guard**

All authenticated pages live in the `(app)` group. `src/routes/(app)/+layout.server.ts`:
```ts
import { redirect } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => {
  if (!locals.user) redirect(303, '/login');
  return { username: locals.user.username };
};
```

- [ ] **Step 3: Move the placeholder home page into the group**

```bash
mkdir -p "src/routes/(app)"
git mv src/routes/+page.svelte "src/routes/(app)/+page.svelte"
```

- [ ] **Step 4: Verify guard redirects**

Run: `npm run dev -- --port 5173 & sleep 5 && curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' http://localhost:5173/ && kill %1`
Expected: `303 http://localhost:5173/login` (route group guard active).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: session middleware and authenticated route group"
```

---

### Task 9: Login and logout

**Files:**
- Create: `src/routes/login/+page.server.ts`, `src/routes/login/+page.svelte`, `src/routes/logout/+page.server.ts`

- [ ] **Step 1: Write the login action**

`src/routes/login/+page.server.ts`:
```ts
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getUserByUsername, verifyPassword, createSession } from '$lib/server/auth';
import { loginLimiter } from '$lib/server/rate-limit';

export const load: PageServerLoad = async ({ locals }) => {
  if (locals.user) redirect(303, '/');
};

export const actions: Actions = {
  default: async ({ request, cookies, getClientAddress }) => {
    const form = await request.formData();
    const username = String(form.get('username') ?? '').trim();
    const password = String(form.get('password') ?? '');
    const key = `${getClientAddress()}|${username}`;

    if (!loginLimiter.allowed(key)) {
      return fail(429, { message: 'Too many attempts. Try again in 15 minutes.' });
    }

    const db = getDb();
    const user = username ? getUserByUsername(db, username) : undefined;
    const ok = user && (await verifyPassword(user.password_hash, password));
    if (!ok) {
      loginLimiter.recordFailure(key);
      return fail(400, { message: 'Invalid username or password.' });
    }

    loginLimiter.recordSuccess(key);
    const token = createSession(db, user.id, request.headers.get('user-agent'));
    cookies.set('session', token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 30 * 24 * 3600
    });
    redirect(303, '/');
  }
};
```

- [ ] **Step 2: Write the login page**

`src/routes/login/+page.svelte`:
```svelte
<script lang="ts">
  import { enhance } from '$app/forms';
  let { form } = $props();
</script>

<main style="max-width:20rem;margin:20vh auto;padding:1rem">
  <h1>Sign in</h1>
  <form method="POST" use:enhance>
    <label style="display:block;margin-bottom:.5rem">
      Username
      <input name="username" autocomplete="username" required
        style="display:block;width:100%;padding:.5rem;margin-top:.25rem" />
    </label>
    <label style="display:block;margin-bottom:1rem">
      Password
      <input name="password" type="password" autocomplete="current-password" required
        style="display:block;width:100%;padding:.5rem;margin-top:.25rem" />
    </label>
    {#if form?.message}<p style="color:#f66">{form.message}</p>{/if}
    <button style="padding:.5rem 1.5rem">Sign in</button>
  </form>
</main>
```

- [ ] **Step 3: Write logout**

`src/routes/logout/+page.server.ts`:
```ts
import { redirect } from '@sveltejs/kit';
import type { Actions } from './$types';
import { getDb } from '$lib/server/db';
import { destroySession } from '$lib/server/auth';

export const actions: Actions = {
  default: async ({ cookies }) => {
    const token = cookies.get('session');
    if (token) destroySession(getDb(), token);
    cookies.delete('session', { path: '/' });
    redirect(303, '/login');
  }
};
```

- [ ] **Step 4: Verify the full login round-trip**

With `.env` filled and the admin seeded (Task 7):
```bash
npm run dev -- --port 5173 & sleep 5
curl -s -c /tmp/jar -o /dev/null -w '%{http_code}\n' \
  -d 'username=parker&password=test' http://localhost:5173/login
curl -s -b /tmp/jar -o /dev/null -w '%{http_code}\n' http://localhost:5173/
kill %1
```
Expected: `303` (login redirect) then `200` (authenticated home page; no redirect to /login).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: login and logout with rate limiting"
```

---

### Task 10: Stream and cover-art proxies

Browser never talks to Navidrome (spec §2). Range header must be forwarded or seeking breaks on iOS.

**Files:**
- Create: `src/routes/api/stream/[id]/+server.ts`, `src/routes/api/coverart/[id]/+server.ts`

- [ ] **Step 1: Write the stream proxy**

`src/routes/api/stream/[id]/+server.ts`:
```ts
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

const PASS_HEADERS = ['content-type', 'content-length', 'accept-ranges', 'content-range'];

export const GET: RequestHandler = async ({ params, locals, request }) => {
  if (!locals.user) error(401, 'Not signed in');
  const range = request.headers.get('range');
  const upstream = await fetch(subsonicFor(locals.user).streamUrl(params.id), {
    headers: range ? { Range: range } : {}
  });
  if (!upstream.ok && upstream.status !== 206) error(upstream.status as any, 'Upstream stream error');

  const headers = new Headers();
  for (const h of PASS_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
};
```

- [ ] **Step 2: Write the cover-art proxy**

`src/routes/api/coverart/[id]/+server.ts`:
```ts
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const GET: RequestHandler = async ({ params, locals, url }) => {
  if (!locals.user) error(401, 'Not signed in');
  const size = /^\d+$/.test(url.searchParams.get('size') ?? '') ? url.searchParams.get('size')! : '300';
  const upstream = await fetch(subsonicFor(locals.user).coverArtUrl(params.id, Number(size)));
  if (!upstream.ok) error(404, 'No cover art');
  return new Response(upstream.body, {
    headers: {
      'content-type': upstream.headers.get('content-type') ?? 'image/jpeg',
      'cache-control': 'private, max-age=86400'
    }
  });
};
```

- [ ] **Step 3: Verify against the real Navidrome**

With `NAVIDROME_URL` pointing at the existing instance and a real track ID (grab one via search in step 4 of Task 11, or from Navidrome's UI URL):
```bash
npm run dev -- --port 5173 & sleep 5
curl -s -b /tmp/jar -o /dev/null -w '%{http_code} %{content_type}\n' http://localhost:5173/api/stream/REPLACE_WITH_TRACK_ID
kill %1
```
Expected: `200 audio/...` (or `206` if a Range request). An unauthenticated curl (no cookie jar) returns `401`.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat: authenticated stream and cover art proxies"
```

---

### Task 11: Library API endpoints

Thin JSON endpoints over the Subsonic client for the frontend to call (browse data is also loaded server-side in page loads; these exist for client-side interactions like search-as-you-type and pulling album tracks into the queue).

**Files:**
- Create: `src/routes/api/library/albums/+server.ts`, `src/routes/api/library/album/[id]/+server.ts`, `src/routes/api/library/artists/+server.ts`, `src/routes/api/library/artist/[id]/+server.ts`, `src/routes/api/library/search/+server.ts`

- [ ] **Step 1: Write the endpoints**

`src/routes/api/library/albums/+server.ts`:
```ts
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

const TYPES = new Set(['newest', 'recent', 'frequent', 'random', 'alphabeticalByName']);

export const GET: RequestHandler = async ({ locals, url }) => {
  if (!locals.user) error(401);
  const type = url.searchParams.get('type') ?? 'newest';
  if (!TYPES.has(type)) error(400, 'bad type');
  const offset = Number(url.searchParams.get('offset') ?? '0') || 0;
  return json(await subsonicFor(locals.user).getAlbumList(type, 40, offset));
};
```

`src/routes/api/library/album/[id]/+server.ts`:
```ts
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const GET: RequestHandler = async ({ locals, params }) => {
  if (!locals.user) error(401);
  return json(await subsonicFor(locals.user).getAlbum(params.id));
};
```

`src/routes/api/library/artists/+server.ts`:
```ts
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.user) error(401);
  return json(await subsonicFor(locals.user).getArtists());
};
```

`src/routes/api/library/artist/[id]/+server.ts`:
```ts
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const GET: RequestHandler = async ({ locals, params }) => {
  if (!locals.user) error(401);
  return json(await subsonicFor(locals.user).getArtist(params.id));
};
```

`src/routes/api/library/search/+server.ts`:
```ts
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const GET: RequestHandler = async ({ locals, url }) => {
  if (!locals.user) error(401);
  const q = (url.searchParams.get('q') ?? '').trim();
  if (q.length < 2) return json({});
  return json(await subsonicFor(locals.user).search(q));
};
```

- [ ] **Step 2: Verify against real Navidrome**

```bash
npm run dev -- --port 5173 & sleep 5
curl -s -b /tmp/jar 'http://localhost:5173/api/library/albums?type=newest' | head -c 300; echo
curl -s -b /tmp/jar 'http://localhost:5173/api/library/search?q=the' | head -c 300; echo
kill %1
```
Expected: JSON arrays/objects with your real albums and search hits.

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "feat: library browse and search API endpoints"
```

---

### Task 12: Queue store

Pure player-queue logic, framework-agnostic and fully unit-tested; a Svelte store wraps it for the UI.

**Files:**
- Create: `src/lib/player/queue.ts`
- Test: `src/lib/player/queue.test.ts`

- [ ] **Step 1: Write the failing test**

`src/lib/player/queue.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { Queue, type Track } from './queue';

const t = (id: string): Track => ({ id, title: id, artist: 'a', album: 'al', durationSec: 100, coverArtId: id });

describe('Queue', () => {
  it('starts empty with no current track', () => {
    const q = new Queue();
    expect(q.current).toBeNull();
    expect(q.next()).toBeNull();
  });

  it('plays through a set queue', () => {
    const q = new Queue();
    q.setQueue([t('1'), t('2'), t('3')], 0);
    expect(q.current?.id).toBe('1');
    expect(q.next()?.id).toBe('2');
    expect(q.next()?.id).toBe('3');
    expect(q.next()).toBeNull(); // end of queue
    expect(q.current?.id).toBe('3'); // stays on last track
  });

  it('starts mid-queue and goes backwards', () => {
    const q = new Queue();
    q.setQueue([t('1'), t('2'), t('3')], 2);
    expect(q.current?.id).toBe('3');
    expect(q.prev()?.id).toBe('2');
    expect(q.prev()?.id).toBe('1');
    expect(q.prev()).toBeNull(); // start of queue
  });

  it('queues a track to play next', () => {
    const q = new Queue();
    q.setQueue([t('1'), t('2')], 0);
    q.addNext(t('9'));
    expect(q.next()?.id).toBe('9');
    expect(q.next()?.id).toBe('2');
  });

  it('appends to the end', () => {
    const q = new Queue();
    q.setQueue([t('1')], 0);
    q.append(t('9'));
    expect(q.next()?.id).toBe('9');
  });

  it('clears', () => {
    const q = new Queue();
    q.setQueue([t('1')], 0);
    q.clear();
    expect(q.current).toBeNull();
    expect(q.tracks.length).toBe(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- queue.test`
Expected: FAIL — cannot find module './queue'.

- [ ] **Step 3: Write implementation**

`src/lib/player/queue.ts`:
```ts
export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  coverArtId: string;
}

export class Queue {
  tracks: Track[] = [];
  index = -1;

  get current(): Track | null {
    return this.tracks[this.index] ?? null;
  }

  setQueue(tracks: Track[], startIndex = 0): void {
    this.tracks = [...tracks];
    this.index = tracks.length ? Math.min(startIndex, tracks.length - 1) : -1;
  }

  next(): Track | null {
    if (this.index + 1 >= this.tracks.length) return null;
    this.index += 1;
    return this.current;
  }

  prev(): Track | null {
    if (this.index <= 0) return null;
    this.index -= 1;
    return this.current;
  }

  addNext(track: Track): void {
    this.tracks.splice(this.index + 1, 0, track);
  }

  append(track: Track): void {
    this.tracks.push(track);
  }

  clear(): void {
    this.tracks = [];
    this.index = -1;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- queue.test`
Expected: 6 passed.

- [ ] **Step 5: Commit**

```bash
git add src/lib/player/queue.ts src/lib/player/queue.test.ts
git commit -m "feat: player queue logic"
```

---

### Task 13: Player store + Player component with Media Session

**Files:**
- Create: `src/lib/player/store.ts`, `src/lib/player/Player.svelte`
- Modify: `src/routes/(app)/+layout.svelte` (create it — group layout with nav + player)

- [ ] **Step 1: Write the player store**

`src/lib/player/store.ts`:
```ts
import { writable } from 'svelte/store';
import { Queue, type Track } from './queue';

export interface PlayerState {
  current: Track | null;
  tracks: Track[];
  index: number;
  playing: boolean;
}

const q = new Queue();

function snapshot(playing: boolean): PlayerState {
  return { current: q.current, tracks: [...q.tracks], index: q.index, playing };
}

const { subscribe, set } = writable<PlayerState>(snapshot(false));
let playing = false;

function emit() {
  set(snapshot(playing));
}

export const player = {
  subscribe,
  playQueue(tracks: Track[], startIndex = 0) {
    q.setQueue(tracks, startIndex);
    playing = true;
    emit();
  },
  next() {
    if (q.next()) { playing = true; } else { playing = false; }
    emit();
  },
  prev() {
    if (q.prev()) playing = true;
    emit();
  },
  addNext(track: Track) { q.addNext(track); emit(); },
  append(track: Track) { q.append(track); emit(); },
  setPlaying(p: boolean) { playing = p; emit(); }
};

/** Map a Subsonic song payload to a player Track. */
export function toTrack(s: any): Track {
  return {
    id: s.id,
    title: s.title ?? 'Unknown',
    artist: s.artist ?? 'Unknown artist',
    album: s.album ?? '',
    durationSec: s.duration ?? 0,
    coverArtId: s.coverArt ?? s.id
  };
}
```

- [ ] **Step 2: Write the Player component**

`src/lib/player/Player.svelte`:
```svelte
<script lang="ts">
  import { player } from './store';

  let audio: HTMLAudioElement | undefined = $state();
  let currentId: string | null = $state(null);

  $effect(() => {
    const st = $player;
    if (!audio) return;

    if (st.current && st.current.id !== currentId) {
      currentId = st.current.id;
      audio.src = `/api/stream/${st.current.id}`;
      if (st.playing) audio.play().catch(() => player.setPlaying(false));
      updateMediaSession(st.current);
    } else if (st.current) {
      if (st.playing && audio.paused) audio.play().catch(() => player.setPlaying(false));
      if (!st.playing && !audio.paused) audio.pause();
    }
  });

  function updateMediaSession(t: { title: string; artist: string; album: string; coverArtId: string }) {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist,
      album: t.album,
      artwork: [
        { src: `/api/coverart/${t.coverArtId}?size=96`, sizes: '96x96' },
        { src: `/api/coverart/${t.coverArtId}?size=512`, sizes: '512x512' }
      ]
    });
    navigator.mediaSession.setActionHandler('play', () => player.setPlaying(true));
    navigator.mediaSession.setActionHandler('pause', () => player.setPlaying(false));
    navigator.mediaSession.setActionHandler('nexttrack', () => player.next());
    navigator.mediaSession.setActionHandler('previoustrack', () => player.prev());
    navigator.mediaSession.setActionHandler('seekto', (d) => {
      if (audio && d.seekTime != null) audio.currentTime = d.seekTime;
    });
  }

  function fmt(s: number) {
    return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  }

  let elapsed = $state(0);
</script>

<audio
  bind:this={audio}
  onended={() => player.next()}
  onplay={() => player.setPlaying(true)}
  onpause={() => { if (audio && !audio.ended) player.setPlaying(false); }}
  ontimeupdate={() => { if (audio) elapsed = audio.currentTime; }}
></audio>

{#if $player.current}
  <div style="position:fixed;bottom:0;left:0;right:0;background:#222;display:flex;align-items:center;gap:.75rem;padding:.5rem .75rem;border-top:1px solid #333">
    <img src={`/api/coverart/${$player.current.coverArtId}?size=96`} alt="" width="48" height="48" style="border-radius:4px" />
    <div style="flex:1;min-width:0">
      <div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{$player.current.title}</div>
      <div style="font-size:.8rem;color:#aaa">{$player.current.artist} · {fmt(elapsed)} / {fmt($player.current.durationSec)}</div>
    </div>
    <button onclick={() => player.prev()} aria-label="Previous" style="font-size:1.2rem">⏮</button>
    <button onclick={() => player.setPlaying(!$player.playing)} aria-label="Play/pause" style="font-size:1.5rem">
      {$player.playing ? '⏸' : '▶️'}
    </button>
    <button onclick={() => player.next()} aria-label="Next" style="font-size:1.2rem">⏭</button>
  </div>
{/if}
```

- [ ] **Step 3: Write the (app) group layout with nav + player**

`src/routes/(app)/+layout.svelte`:
```svelte
<script lang="ts">
  import Player from '$lib/player/Player.svelte';
  let { data, children } = $props();
</script>

<nav style="display:flex;gap:1rem;align-items:center;padding:.75rem 1rem;border-bottom:1px solid #333">
  <a href="/" style="color:#eee;font-weight:600;text-decoration:none">♫ flipside</a>
  <a href="/artists" style="color:#bbb">Artists</a>
  <a href="/search" style="color:#bbb">Search</a>
  <span style="flex:1"></span>
  <span style="color:#888">{data.username}</span>
  <form method="POST" action="/logout"><button>Sign out</button></form>
</nav>

<main style="padding:1rem;padding-bottom:6rem">
  {@render children()}
</main>

<Player />
```

- [ ] **Step 4: Verify build compiles**

Run: `npm run check && npm run build`
Expected: no type errors, build succeeds.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: audio player with media session lock-screen controls"
```

---

### Task 14: Browse and search pages

**Files:**
- Modify: `src/routes/(app)/+page.svelte` (albums home)
- Create: `src/routes/(app)/+page.server.ts`, `src/routes/(app)/album/[id]/+page.server.ts`, `src/routes/(app)/album/[id]/+page.svelte`, `src/routes/(app)/artists/+page.server.ts`, `src/routes/(app)/artists/+page.svelte`, `src/routes/(app)/artist/[id]/+page.server.ts`, `src/routes/(app)/artist/[id]/+page.svelte`, `src/routes/(app)/search/+page.svelte`, `src/lib/components/AlbumGrid.svelte`

- [ ] **Step 1: Album grid component**

`src/lib/components/AlbumGrid.svelte`:
```svelte
<script lang="ts">
  let { albums } = $props();
</script>

<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:1rem">
  {#each albums as a (a.id)}
    <a href={`/album/${a.id}`} style="color:#eee;text-decoration:none">
      <img src={`/api/coverart/${a.coverArt ?? a.id}?size=300`} alt=""
        style="width:100%;aspect-ratio:1;object-fit:cover;border-radius:6px;background:#333" loading="lazy" />
      <div style="margin-top:.4rem;font-size:.9rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{a.name}</div>
      <div style="font-size:.8rem;color:#999">{a.artist ?? ''}</div>
    </a>
  {/each}
</div>
```

- [ ] **Step 2: Home page (recently added + recently played)**

`src/routes/(app)/+page.server.ts`:
```ts
import type { PageServerLoad } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const load: PageServerLoad = async ({ locals }) => {
  const c = subsonicFor(locals.user!);
  const [newest, recent] = await Promise.all([
    c.getAlbumList('newest', 20),
    c.getAlbumList('recent', 20)
  ]);
  return { newest, recent };
};
```

`src/routes/(app)/+page.svelte`:
```svelte
<script lang="ts">
  import AlbumGrid from '$lib/components/AlbumGrid.svelte';
  let { data } = $props();
</script>

<h2>Recently added</h2>
<AlbumGrid albums={data.newest} />

{#if data.recent.length}
  <h2 style="margin-top:2rem">Recently played</h2>
  <AlbumGrid albums={data.recent} />
{/if}
```

- [ ] **Step 3: Album detail with play controls**

`src/routes/(app)/album/[id]/+page.server.ts`:
```ts
import type { PageServerLoad } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const load: PageServerLoad = async ({ locals, params }) => {
  return { album: await subsonicFor(locals.user!).getAlbum(params.id) };
};
```

`src/routes/(app)/album/[id]/+page.svelte`:
```svelte
<script lang="ts">
  import { player, toTrack } from '$lib/player/store';
  let { data } = $props();
  const songs = $derived(data.album.song ?? []);
  const tracks = $derived(songs.map(toTrack));
</script>

<div style="display:flex;gap:1rem;align-items:flex-end;margin-bottom:1rem">
  <img src={`/api/coverart/${data.album.coverArt ?? data.album.id}?size=300`} alt=""
    style="width:160px;aspect-ratio:1;border-radius:8px;background:#333" />
  <div>
    <h1 style="margin:0">{data.album.name}</h1>
    <p style="color:#aaa;margin:.25rem 0">{data.album.artist} {data.album.year ? `· ${data.album.year}` : ''}</p>
    <button onclick={() => player.playQueue(tracks, 0)} style="padding:.5rem 1.25rem">▶ Play album</button>
  </div>
</div>

<ol style="list-style:none;padding:0">
  {#each songs as s, i (s.id)}
    <li style="display:flex;gap:.75rem;padding:.5rem;border-bottom:1px solid #2a2a2a;align-items:center">
      <button onclick={() => player.playQueue(tracks, i)} aria-label={`Play ${s.title}`}>▶</button>
      <span style="flex:1">{s.title}</span>
      <button onclick={() => player.append(toTrack(s))} aria-label="Add to queue">＋</button>
    </li>
  {/each}
</ol>
```

- [ ] **Step 4: Artists list and artist detail**

`src/routes/(app)/artists/+page.server.ts`:
```ts
import type { PageServerLoad } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const load: PageServerLoad = async ({ locals }) => {
  return { artists: await subsonicFor(locals.user!).getArtists() };
};
```

`src/routes/(app)/artists/+page.svelte`:
```svelte
<script lang="ts">
  let { data } = $props();
</script>

<h1>Artists</h1>
<ul style="list-style:none;padding:0;columns:2">
  {#each data.artists as a (a.id)}
    <li style="padding:.3rem 0"><a href={`/artist/${a.id}`} style="color:#eee">{a.name}</a></li>
  {/each}
</ul>
```

`src/routes/(app)/artist/[id]/+page.server.ts`:
```ts
import type { PageServerLoad } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const load: PageServerLoad = async ({ locals, params }) => {
  return { artist: await subsonicFor(locals.user!).getArtist(params.id) };
};
```

`src/routes/(app)/artist/[id]/+page.svelte`:
```svelte
<script lang="ts">
  import AlbumGrid from '$lib/components/AlbumGrid.svelte';
  let { data } = $props();
</script>

<h1>{data.artist.name}</h1>
<AlbumGrid albums={data.artist.album ?? []} />
```

- [ ] **Step 5: Search page (client-side, debounced)**

`src/routes/(app)/search/+page.svelte`:
```svelte
<script lang="ts">
  import { player, toTrack } from '$lib/player/store';
  import AlbumGrid from '$lib/components/AlbumGrid.svelte';

  let q = $state('');
  let results: { artist?: any[]; album?: any[]; song?: any[] } = $state({});
  let timer: ReturnType<typeof setTimeout>;

  function onInput() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (q.trim().length < 2) { results = {}; return; }
      const res = await fetch(`/api/library/search?q=${encodeURIComponent(q)}`);
      if (res.ok) results = await res.json();
    }, 250);
  }
</script>

<h1>Search</h1>
<input bind:value={q} oninput={onInput} placeholder="Songs, albums, artists…"
  style="width:100%;padding:.6rem;font-size:1rem" autofocus />

{#if results.song?.length}
  <h2>Songs</h2>
  <ul style="list-style:none;padding:0">
    {#each results.song as s (s.id)}
      <li style="display:flex;gap:.75rem;padding:.4rem;align-items:center;border-bottom:1px solid #2a2a2a">
        <button onclick={() => player.playQueue([toTrack(s)], 0)} aria-label={`Play ${s.title}`}>▶</button>
        <span style="flex:1">{s.title} <span style="color:#999">— {s.artist}</span></span>
        <button onclick={() => player.append(toTrack(s))} aria-label="Add to queue">＋</button>
      </li>
    {/each}
  </ul>
{/if}

{#if results.album?.length}
  <h2>Albums</h2>
  <AlbumGrid albums={results.album} />
{/if}

{#if results.artist?.length}
  <h2>Artists</h2>
  <ul style="list-style:none;padding:0">
    {#each results.artist as a (a.id)}
      <li><a href={`/artist/${a.id}`} style="color:#eee">{a.name}</a></li>
    {/each}
  </ul>
{/if}
```

- [ ] **Step 6: Verify in a browser**

Run `npm run dev`, sign in, and check: home shows album art; clicking an album shows tracks; "Play album" starts audio; next/prev/pause work; search finds songs and plays them.

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "feat: browse, album, artist, and search pages"
```

---

### Task 15: PWA manifest + service worker

Installability on iOS home screen. Minimal service worker (network-first; offline is explicitly out of scope per spec).

**Files:**
- Create: `static/manifest.webmanifest`, `src/service-worker.ts`, `static/icons/icon-192.png`, `static/icons/icon-512.png`

- [ ] **Step 1: Create the manifest**

`static/manifest.webmanifest`:
```json
{
  "name": "Flipside",
  "short_name": "Music",
  "start_url": "/",
  "display": "standalone",
  "background_color": "#16161d",
  "theme_color": "#16161d",
  "icons": [
    { "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png" }
  ]
}
```

- [ ] **Step 2: Generate placeholder icons**

```bash
mkdir -p static/icons
convert -size 192x192 xc:'#5b8def' static/icons/icon-192.png
convert -size 512x512 xc:'#5b8def' static/icons/icon-512.png
```
(If ImageMagick is missing: `sudo apt install imagemagick`, or drop in any two square PNGs with these names.)

- [ ] **Step 3: Create the service worker**

SvelteKit auto-registers `src/service-worker.ts`. Keep it minimal — cache the app shell, never cache audio:

`src/service-worker.ts`:
```ts
/// <reference types="@sveltejs/kit" />
import { build, files, version } from '$service-worker';

const CACHE = `app-${version}`;
const ASSETS = [...build, ...files];

self.addEventListener('install', (event: any) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
});

self.addEventListener('activate', (event: any) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
});

self.addEventListener('fetch', (event: any) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  event.respondWith(
    caches.match(event.request).then((hit) => hit ?? fetch(event.request))
  );
});
```

- [ ] **Step 4: Verify**

Run: `npm run build && npm run preview & sleep 3 && curl -s http://localhost:4173/manifest.webmanifest | grep short_name && kill %1`
Expected: prints the `short_name` line. (Real install test happens in Task 17 on the phone.)

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: pwa manifest, icons, and app-shell service worker"
```

---

### Task 16: Docker Compose deployment

**Files:**
- Create: `Dockerfile`, `docker-compose.yml`, `Caddyfile`, `.dockerignore`

- [ ] **Step 1: Create the Dockerfile**

`Dockerfile`:
```dockerfile
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/build ./build
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./
COPY scripts ./scripts
EXPOSE 3000
CMD ["node", "build"]
```

`.dockerignore`:
```
node_modules
.svelte-kit
build
data
.env
.git
docs
```

- [ ] **Step 2: Create the Caddyfile**

`Caddyfile` (local/VPN phase — port 80; the public/TLS variant is a Phase 4 task):
```
:80 {
	encode gzip
	reverse_proxy companion:3000
}
```

- [ ] **Step 3: Create docker-compose.yml**

```yaml
services:
  caddy:
    image: caddy:2-alpine
    ports:
      - "80:80"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
    depends_on:
      - companion

  companion:
    build: .
    environment:
      DATABASE_PATH: /data/companion.db
      SECRET_KEY: ${SECRET_KEY}
      NAVIDROME_URL: http://navidrome:4533
      ORIGIN: ${ORIGIN}
    volumes:
      - companion_data:/data
    depends_on:
      - navidrome
    # Not exposed publicly; only Caddy reaches it.

  navidrome:
    image: deluan/navidrome:0.58.0   # pinned per spec §2
    environment:
      ND_SCANSCHEDULE: 1h
    volumes:
      - navidrome_data:/data
      - ${MUSIC_PATH:-./music}:/music:ro
    # No ports: internal-only per spec §6.

volumes:
  caddy_data:
  companion_data:
  navidrome_data:
```

Note: `:ro` on the music mount is correct for Phase 1 (player only). Phase 3 (uploads) changes it to read-write.

- [ ] **Step 4: Bring the stack up and seed the admin**

```bash
echo "SECRET_KEY=$(openssl rand -hex 32)" > .env
echo "ORIGIN=http://<server-ip>" >> .env   # the EXACT url phones/browsers will use, or login POSTs fail CSRF
echo "MUSIC_PATH=/path/to/your/music" >> .env   # point at the real music dir
docker compose up -d --build
# Create the Navidrome admin (one-time, via its internal UI or CLI), then seed the companion user:
docker compose exec -e ADMIN_USER=parker -e ADMIN_PASS=changeme \
  -e NAV_USER=<navidrome-user> -e NAV_PASS=<navidrome-pass> \
  companion node scripts/create-admin.js
```

- [ ] **Step 5: Verify the full stack**

Run: `curl -s -o /dev/null -w '%{http_code}\n' http://localhost/login`
Expected: `200`. Then sign in from a browser at `http://<server-ip>/` and play a track.
Also verify Navidrome is NOT directly reachable: `curl -s -o /dev/null -w '%{http_code}\n' http://localhost:4533` → connection refused.

- [ ] **Step 6: Commit**

```bash
git add Dockerfile docker-compose.yml Caddyfile .dockerignore
git commit -m "feat: docker compose stack with caddy and pinned navidrome"
```

---

### Task 17: End-to-end acceptance on iPhone

No new code — the Phase 1 exit checklist, run on the real network.

- [ ] **Step 0:** Confirm .env ORIGIN matches the URL you'll type on the phone (http://<server-ip>), then docker compose up -d --build.
- [ ] **Step 1:** Run all tests one final time: `npm test` → all pass; `npm run check` → no errors.
- [ ] **Step 2:** With the Compose stack up on the home server, open `http://<server-ip>/` in iOS Safari over the VPN. Sign in.
- [ ] **Step 3:** Share → "Add to Home Screen". Confirm the app opens standalone (no Safari chrome).
- [ ] **Step 4:** Play an album. Lock the phone. Confirm: audio continues; lock screen shows title/artist/artwork; play/pause/next/previous work from the lock screen.
- [ ] **Step 5:** Confirm seeking works (drag the lock-screen scrubber) — exercises Range-header proxying.
- [ ] **Step 6:** Search for a song, play it, queue another with ＋, confirm it plays next after the first ends.
- [ ] **Step 7:** Note any iOS-specific failures in `docs/design/notes/phase1-acceptance.md` (create it; bullet list). Fix blockers before declaring Phase 1 done; cosmetic issues become Phase 2 backlog lines in the same file.
- [ ] **Step 8:** Commit the notes file: `git add docs/design/notes/ && git commit -m "docs: phase 1 acceptance notes"`

---

## Self-review (completed during plan writing)

- **Spec coverage (Phase 1 scope only):** PWA login/browse/search/queue/streaming ✅ (Tasks 8–15), lock-screen controls ✅ (Task 13), cookie sessions + argon2 + rate limiting ✅ (Tasks 4, 5, 9), Navidrome never exposed ✅ (Tasks 10, 16), paired credentials encrypted at rest ✅ (Tasks 3, 7), pinned Navidrome ✅ (Task 16). Invites/uploads/stations/provenance are Phases 2–3, not in this plan.
- **Type consistency:** `SessionUser` (Task 4) used by `app.d.ts` (Task 1), `subsonicFor` (Task 6), and routes; `Track`/`Queue` (Task 12) used by store (Task 13) and pages (Task 14); `toTrack` defined once in the store.
- **Known deviations to flag at execution time:** exact latest-version numbers of npm packages may drift; if `sv check`/build errors surface from version skew, pin to the versions that installed cleanly and note them in the commit.
