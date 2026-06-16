# Path-based shared-pool membership + CD backfill — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Decide shared-pool / CD-badge membership by where a track's file lives (`shared/…`) instead of by fuzzy artist/album tag matching, so ripped CDs stop landing in users' personal Library; add a backfill to repair discs that already failed.

**Architecture:** A server-side membership index (`pool_album` table, keyed by Navidrome album id) is built by walking albums via an admin Subsonic client and reading each track's real `song.path`. The pool browse filters by album-id membership read from that table. The index is rebuilt after ingest sweeps and by an admin backfill route; provenance (`source='cd'`) is now attribution/badge-only.

**Tech Stack:** SvelteKit (Node adapter), TypeScript, better-sqlite3, Subsonic (`getAlbumList2`/`getAlbum`), Vitest.

**Spec:** `docs/design/specs/2026-06-14-cd-pool-membership-design.md`

**Deviations from spec (intentional):** (1) `pool_album` has no `uploaders_json` column — uploader chips already come from `buildAlbumUploaders(contributions)` keyed by `albumKey` (the frontend reads it that way: `shared/+page.svelte:65,83`), so an album-id uploaders column would be dead weight. (2) The backfill is an admin-gated SvelteKit route, not a standalone `scripts/*.ts` file, because plain `scripts/*.js` here (`create-admin.js`) reimplement logic to avoid importing TS; a route reuses the live TS app (`getDb()`, admin client) with zero extra toolchain. The earlier "no ingest endpoint" decision was about an *unauthenticated public write* endpoint — an admin-authed maintenance route is categorically different.

**Assumption (matches existing code):** `MUSIC_ROOT` and `ND_MUSIC_ROOT` point at the same tree (docker-compose sets both to `/music`). `isSharedSong` already tolerates either; the CD-badge match (`song.path` vs stored `file_provenance.file_path`) relies on them aligning, exactly as `findSharedDuplicate`/`listSharedContributions` already do.

---

## File Structure

- **Create** `src/lib/server/pool-membership.ts` — build/read the album-id membership index; admin Subsonic factory.
- **Create** `src/lib/server/pool-membership.test.ts` — classification + table round-trip tests.
- **Create** `src/lib/server/cd-backfill.ts` — restore failed sidecars, re-sweep, rebuild index.
- **Create** `src/lib/server/cd-backfill.test.ts` — backfill behavior tests.
- **Create** `src/routes/api/admin/cd-backfill/+server.ts` — admin-gated POST to run the backfill.
- **Modify** `src/lib/server/db.ts` — migration v13 (`pool_album` table), bump `user_version` to 13.
- **Modify** `src/lib/server/pool-browse.ts` — membership by album id instead of `albumKey`.
- **Modify** `src/lib/server/pool-browse.test.ts` — update to id-based membership.
- **Modify** `src/lib/server/ingest.ts` — rebuild membership after sweeps that change provenance.

---

## Task 1: Migration v13 — `pool_album` table

**Files:**
- Modify: `src/lib/server/db.ts:269-282` (the `if (v < 12) {…}` block and the final `db.pragma('user_version = 12')`)

- [ ] **Step 1: Add the v13 migration block and bump the version**

In `src/lib/server/db.ts`, immediately **after** the closing `}` of the `if (v < 12) {` block and **before** `db.pragma('user_version = 12');`, insert:

```ts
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
```

Then change the final line of `migrate()` from:

```ts
  db.pragma('user_version = 12');
```

to:

```ts
  db.pragma('user_version = 13');
```

- [ ] **Step 2: Write a test that the table exists after migration**

Append to a new file `src/lib/server/pool-membership.test.ts` (this file is fleshed out in Task 2; create it now with just this test):

```ts
import { describe, it, expect } from 'vitest';
import { openDb } from './db';

describe('migration v13', () => {
  it('creates the pool_album table and reports user_version 13', () => {
    const db = openDb(':memory:');
    expect(db.pragma('user_version', { simple: true })).toBe(13);
    const cols = (db.prepare('PRAGMA table_info(pool_album)').all() as any[]).map((r) => r.name);
    expect(cols).toEqual(['nd_album_id', 'is_cd', 'refreshed_at']);
  });
});
```

- [ ] **Step 3: Run the test**

Run: `npx vitest run src/lib/server/pool-membership.test.ts`
Expected: PASS (1 test).

- [ ] **Step 4: Commit**

```bash
git add src/lib/server/db.ts src/lib/server/pool-membership.test.ts
git commit -m "feat(db): v13 pool_album membership table

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 2: `pool-membership.ts` — build & read the index

**Files:**
- Create: `src/lib/server/pool-membership.ts`
- Test: `src/lib/server/pool-membership.test.ts`

- [ ] **Step 1: Write failing tests for classification, read, and freshness**

Append to `src/lib/server/pool-membership.test.ts`:

```ts
import { rebuildMembership, getMembership, ensureMembershipFresh } from './pool-membership';
import type { SubsonicAlbum, SubsonicSong } from './subsonic';

/** Minimal fake Subsonic client: a fixed album list + per-id songs with paths. */
function fakeClient(albums: SubsonicAlbum[], songsByAlbum: Record<string, SubsonicSong[]>) {
  return {
    async getAlbumList(_type: string, size: number, offset: number) {
      return albums.slice(offset, offset + size);
    },
    async getAlbum(id: string) {
      return { id, name: id, song: songsByAlbum[id] ?? [] } as SubsonicAlbum;
    }
  } as any;
}

const song = (id: string, path: string): SubsonicSong => ({ id, title: id, path });

describe('rebuildMembership', () => {
  it('classifies an album shared iff a track lives under shared/, cd iff a shared track has source=cd provenance', async () => {
    const db = openDb(':memory:');
    process.env.MUSIC_ROOT = '/music';
    delete process.env.ND_MUSIC_ROOT;
    // A1: under shared/ with a cd provenance row -> shared + cd
    // A2: under shared/ but no provenance        -> shared, not cd
    // A3: under users/ only                       -> not shared
    db.prepare(
      `INSERT INTO file_provenance (file_path, action, source, acting_username)
       VALUES ('/music/shared/Band/Album/01.flac','upload','cd','cd-ingest')`
    ).run();
    const albums = [{ id: 'A1', name: 'A1' }, { id: 'A2', name: 'A2' }, { id: 'A3', name: 'A3' }];
    const client = fakeClient(albums, {
      A1: [song('s1', '/music/shared/Band/Album/01.flac')],
      A2: [song('s2', '/music/shared/Other/Disc/01.flac')],
      A3: [song('s3', '/music/users/alice/Band/01.flac')]
    });

    const res = await rebuildMembership(db, client);
    expect(res).toEqual({ albums: 3, shared: 2, cd: 1 });

    const m = getMembership(db);
    expect([...m.sharedIds].sort()).toEqual(['A1', 'A2']);
    expect([...m.cdIds]).toEqual(['A1']);
  });

  it('replaces prior rows on each rebuild (no stale ids linger)', async () => {
    const db = openDb(':memory:');
    process.env.MUSIC_ROOT = '/music';
    db.prepare(`INSERT INTO pool_album (nd_album_id, is_cd, refreshed_at) VALUES ('OLD',1,'2000-01-01T00:00:00Z')`).run();
    const client = fakeClient([{ id: 'NEW', name: 'NEW' }], { NEW: [song('s', '/music/shared/X/Y/1.flac')] });
    await rebuildMembership(db, client);
    expect([...getMembership(db).sharedIds]).toEqual(['NEW']);
  });
});

describe('ensureMembershipFresh', () => {
  it('does not throw and leaves an empty table queued for rebuild', () => {
    const db = openDb(':memory:');
    expect(() => ensureMembershipFresh(db)).not.toThrow();
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/lib/server/pool-membership.test.ts`
Expected: FAIL — `Cannot find module './pool-membership'` / exports undefined.

- [ ] **Step 3: Implement `pool-membership.ts`**

Create `src/lib/server/pool-membership.ts`:

```ts
/**
 * Path-based shared-pool membership. The shared pool IS the `shared/` subtree:
 * an album is in the pool iff at least one of its tracks lives under shared/
 * (read from Navidrome's reported song.path — requires DefaultReportRealPath,
 * already required by shared-pool.ts). CD-badged iff a shared track of that
 * album has a source='cd' provenance row. Replaces the fragile artist|album
 * tag-string join that misfiled CDs into users' personal Library.
 */
import type { Db } from './db';
import { SubsonicClient, type SubsonicAlbum, type SubsonicSong } from './subsonic';
import { isSharedSong } from './shared-pool';

const STALE_MS = 24 * 60 * 60 * 1000;

export interface Membership {
  sharedIds: Set<string>;
  cdIds: Set<string>;
}

export interface RebuildResult {
  albums: number;
  shared: number;
  cd: number;
}

/** Admin-credentialed Subsonic client (sees the whole tree). Mirrors scan-queue.ts. */
export function adminSubsonic(): SubsonicClient {
  const { ND_ADMIN_USER, ND_ADMIN_PASS, NAVIDROME_URL } = process.env;
  if (!ND_ADMIN_USER || !ND_ADMIN_PASS) throw new Error('ND_ADMIN_USER and ND_ADMIN_PASS must be set');
  return new SubsonicClient(NAVIDROME_URL ?? 'http://localhost:4533', ND_ADMIN_USER, ND_ADMIN_PASS);
}

/** Walk every album, classify by track file path, and rewrite pool_album. */
export async function rebuildMembership(db: Db, client: SubsonicClient = adminSubsonic()): Promise<RebuildResult> {
  const albums: SubsonicAlbum[] = [];
  const PAGE = 500;
  for (let offset = 0; ; offset += PAGE) {
    const page = await client.getAlbumList('alphabeticalByName', PAGE, offset);
    albums.push(...page);
    if (page.length < PAGE) break;
  }

  const isCdPath = db.prepare("SELECT 1 FROM file_provenance WHERE file_path = ? AND source = 'cd' LIMIT 1");
  const rows: { id: string; isCd: number }[] = [];
  for (const a of albums) {
    const full = await client.getAlbum(a.id);
    const shared = (full.song ?? []).filter((s: SubsonicSong) => isSharedSong(s));
    if (shared.length === 0) continue;
    const isCd = shared.some((s: SubsonicSong) => s.path && isCdPath.get(s.path)) ? 1 : 0;
    rows.push({ id: a.id, isCd });
  }

  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare('DELETE FROM pool_album').run();
    const ins = db.prepare('INSERT INTO pool_album (nd_album_id, is_cd, refreshed_at) VALUES (?, ?, ?)');
    for (const r of rows) ins.run(r.id, r.isCd, now);
  })();

  return { albums: albums.length, shared: rows.length, cd: rows.filter((r) => r.isCd).length };
}

/** Read the index into id sets for the browse layer. */
export function getMembership(db: Db): Membership {
  const rows = db.prepare('SELECT nd_album_id, is_cd FROM pool_album').all() as { nd_album_id: string; is_cd: number }[];
  const sharedIds = new Set<string>();
  const cdIds = new Set<string>();
  for (const r of rows) {
    sharedIds.add(r.nd_album_id);
    if (r.is_cd) cdIds.add(r.nd_album_id);
  }
  return { sharedIds, cdIds };
}

let rebuilding = false;

/**
 * Non-blocking freshness guard for page loads: if the index is empty or older
 * than STALE_MS, kick off a background rebuild and return immediately. The
 * caller serves whatever is currently in pool_album (possibly empty on first
 * load after a fresh deploy; the next load — seconds later — has data).
 */
export function ensureMembershipFresh(db: Db): void {
  const row = db.prepare('SELECT count(*) AS c, max(refreshed_at) AS m FROM pool_album').get() as { c: number; m: string | null };
  const stale = row.c === 0 || !row.m || Date.now() - Date.parse(row.m) > STALE_MS;
  if (!stale || rebuilding) return;
  rebuilding = true;
  Promise.resolve()
    .then(() => rebuildMembership(db))
    .catch((e) => console.error('membership: background rebuild failed —', e))
    .finally(() => { rebuilding = false; });
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/lib/server/pool-membership.test.ts`
Expected: PASS (all tests, including the Task 1 migration test).

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/pool-membership.ts src/lib/server/pool-membership.test.ts
git commit -m "feat(pool): path-based membership index (pool_album)

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 3: Switch `pool-browse.ts` to album-id membership

**Files:**
- Modify: `src/lib/server/pool-browse.ts`
- Test: `src/lib/server/pool-browse.test.ts`

- [ ] **Step 1: Update the tests to the id-based API**

Open `src/lib/server/pool-browse.test.ts`. Replace the `describe('partitionAlbums', …)` block (around line 17-30) with:

```ts
describe('partitionAlbums', () => {
  it('splits accessible albums by membership id set, not by tag strings', () => {
    const albums = [
      { id: 'A1', name: 'Hits', artist: 'Band' },
      { id: 'A2', name: 'Demos', artist: 'Band' }
    ] as any;
    const { shared, library } = partitionAlbums(albums, new Set(['A1']));
    expect(shared.map((a) => a.id)).toEqual(['A1']);
    expect(library.map((a) => a.id)).toEqual(['A2']);
  });
});
```

If the file imports `sharedPoolMeta`, remove it from the import on line 6 (it no longer exists). The remaining imports stay: `albumKey, partitionAlbums, buildAlbumUploaders`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/lib/server/pool-browse.test.ts`
Expected: FAIL — `partitionAlbums` still expects a key set built from `albumKey`, and/or `sharedPoolMeta` import error.

- [ ] **Step 3: Edit `pool-browse.ts`**

In `src/lib/server/pool-browse.ts`:

(a) Update imports (top of file) — add membership, drop nothing else:

```ts
import { albumKey, dedupeAlbums, dedupeSongs } from '$lib/dedupe';
import { getMembership, ensureMembershipFresh } from './pool-membership';
```

(b) **Delete** the `SharedPoolMeta` interface and the `sharedPoolMeta` function (lines 17-37). They are replaced by `getMembership`.

(c) Replace `partitionAlbums` (lines 44-53) with an id-set version:

```ts
/** Split accessible albums into shared-pool vs the user's own library, by album id. */
export function partitionAlbums(albums: SubsonicAlbum[], sharedIds: Set<string>): PartitionedAlbums {
  const shared: SubsonicAlbum[] = [];
  const library: SubsonicAlbum[] = [];
  for (const a of albums) {
    if (sharedIds.has(a.id)) shared.push(a);
    else library.push(a);
  }
  return { shared, library };
}
```

(d) Replace `listSharedAlbums` (lines 100-109) with:

```ts
export async function listSharedAlbums(db: Db, client: SubsonicClient): Promise<SharedAlbumsView> {
  ensureMembershipFresh(db);
  const membership = getMembership(db);
  const contributions = listSharedContributions(db);
  const { shared } = partitionAlbums(await listAccessibleAlbums(client), membership.sharedIds);
  const albums = dedupeAlbums(shared);
  const cdAlbumIds = albums.filter((a) => membership.cdIds.has(a.id)).map((a) => a.id);
  const genres = [...new Set(albums.map((a) => a.genre).filter((g): g is string => !!g))].sort();
  const albumUploaders = buildAlbumUploaders(contributions);
  const uploaders = [...new Set(contributions.map((c) => c.acting_username))].sort();
  return { albums, cdAlbumIds, genres, uploaders, albumUploaders };
}
```

(e) Replace `listLibraryAlbums` (lines 123-126) with:

```ts
export async function listLibraryAlbums(db: Db, client: SubsonicClient): Promise<SubsonicAlbum[]> {
  ensureMembershipFresh(db);
  const { library } = partitionAlbums(await listAccessibleAlbums(client), getMembership(db).sharedIds);
  return library;
}
```

(f) `buildAlbumUploaders` (lines 83-96) is unchanged — it stays keyed by `albumKey`, which is what `shared/+page.svelte:65,83` reads.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/lib/server/pool-browse.test.ts`
Expected: PASS. If a test referenced the deleted `sharedPoolMeta`, delete that test block — its behavior is now covered by `pool-membership.test.ts`.

- [ ] **Step 5: Typecheck**

Run: `npm run check`
Expected: no errors in `pool-browse.ts` or its consumers (`shared/+page.server.ts`, `library/all/+page.server.ts`, `api/pool/tracks/+server.ts`). The returned `SharedAlbumsView` shape is unchanged, so consumers are untouched.

- [ ] **Step 6: Commit**

```bash
git add src/lib/server/pool-browse.ts src/lib/server/pool-browse.test.ts
git commit -m "feat(pool): browse membership by album id, not tag strings

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 4: Rebuild the index after ingest sweeps

**Files:**
- Modify: `src/lib/server/ingest.ts:233-243` (`startIngestSweep`)

- [ ] **Step 1: Add the import**

At the top of `src/lib/server/ingest.ts`, after the existing `import { findSharedDuplicate } from './shared-pool';` line, add:

```ts
import { rebuildMembership } from './pool-membership';
```

- [ ] **Step 2: Make the sweep rebuild membership when provenance changed (or the index is empty)**

Replace `startIngestSweep` (lines 233-243) with:

```ts
/** Sweep CD-ingest sidecars on boot and every 5 minutes thereafter, rebuilding
 *  the pool membership index whenever a sweep changed provenance (or the index
 *  is empty, e.g. first boot after deploy). */
export function startIngestSweep(): void {
  if (sweepTimer) return;
  const run = async () => {
    try {
      const db = getDb();
      const r = processIngestSidecars(db);
      const empty = (db.prepare('SELECT count(*) AS c FROM pool_album').get() as { c: number }).c === 0;
      if (r.inserted > 0 || r.failed > 0 || empty) {
        await rebuildMembership(db);
      }
    } catch (e) {
      console.error('ingest: sweep cycle failed —', e);
    }
  };
  void run();
  sweepTimer = setInterval(() => void run(), SWEEP_INTERVAL_MS);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
}
```

- [ ] **Step 3: Verify existing ingest tests still pass**

Run: `npx vitest run src/lib/server/ingest.test.ts`
Expected: PASS. `processIngestSidecars` is unchanged; `startIngestSweep` is not exercised by the unit tests (it does network I/O), so no test changes are needed.

- [ ] **Step 4: Typecheck**

Run: `npm run check`
Expected: no errors. (No import cycle: `pool-membership` imports `shared-pool` + `subsonic`, neither of which imports `ingest`.)

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/ingest.ts
git commit -m "feat(ingest): rebuild pool membership after sweeps that change provenance

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 5: Backfill core — `cd-backfill.ts`

**Files:**
- Create: `src/lib/server/cd-backfill.ts`
- Test: `src/lib/server/cd-backfill.test.ts`

- [ ] **Step 1: Write failing tests**

Create `src/lib/server/cd-backfill.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from './db';
import { restoreSidecars, runBackfill } from './cd-backfill';

let db: Db;
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'backfill-'));
  db = openDb(':memory:');
  process.env.MUSIC_ROOT = root;
  return () => rmSync(root, { recursive: true, force: true });
});

function writeSidecar(rel: string, name: string, body: string) {
  const dir = join(root, 'shared', rel);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), body);
}

const goodSidecar = JSON.stringify({
  source: 'CD', artist: 'Band', album: 'Album',
  tracks: [{ file: '01.flac', title: 'One', size_bytes: 1000 }]
});

describe('restoreSidecars', () => {
  it('renames .bad (and .done when asked) back to .ingest.json', () => {
    writeSidecar('Band/Album', '.ingest.json.bad', '{bad');
    writeSidecar('Other/Disc', '.ingest.json.done', goodSidecar);
    const restored = restoreSidecars(root, { includeDone: true });
    expect(restored).toHaveLength(2);
    expect(existsSync(join(root, 'shared/Band/Album/.ingest.json'))).toBe(true);
    expect(existsSync(join(root, 'shared/Other/Disc/.ingest.json'))).toBe(true);
  });

  it('leaves .done alone when includeDone is false', () => {
    writeSidecar('Other/Disc', '.ingest.json.done', goodSidecar);
    expect(restoreSidecars(root, { includeDone: false })).toHaveLength(0);
    expect(existsSync(join(root, 'shared/Other/Disc/.ingest.json.done'))).toBe(true);
  });
});

describe('runBackfill', () => {
  const fakeClient = { async getAlbumList() { return []; }, async getAlbum() { return { song: [] }; } } as any;

  it('restores a previously-bad sidecar, re-sweeps it into provenance, and reports counts', async () => {
    // Was set aside as malformed; now its content is valid (the fix landed).
    writeSidecar('Band/Album', '.ingest.json.bad', goodSidecar);
    // The track file must exist for the re-sweep to record it.
    writeFileSync(join(root, 'shared/Band/Album/01.flac'), 'x'.repeat(1000));

    const res = await runBackfill(db, fakeClient, {});
    expect(res.restored).toBe(1);
    expect(res.processed).toBe(1);
    expect(res.inserted).toBe(1);

    const prov = db.prepare("SELECT count(*) AS c FROM file_provenance WHERE source='cd'").get() as { c: number };
    expect(prov.c).toBe(1);
  });

  it('dry-run reports restorable sidecars without renaming or writing', async () => {
    writeSidecar('Band/Album', '.ingest.json.bad', goodSidecar);
    const res = await runBackfill(db, fakeClient, { dryRun: true });
    expect(res.restored).toBe(1);
    expect(res.inserted).toBe(0);
    expect(existsSync(join(root, 'shared/Band/Album/.ingest.json.bad'))).toBe(true); // untouched
    const prov = db.prepare('SELECT count(*) AS c FROM file_provenance').get() as { c: number };
    expect(prov.c).toBe(0);
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/lib/server/cd-backfill.test.ts`
Expected: FAIL — `Cannot find module './cd-backfill'`.

- [ ] **Step 3: Implement `cd-backfill.ts`**

Create `src/lib/server/cd-backfill.ts`:

```ts
/**
 * One-shot repair for CD ingestion. Discs that previously failed to ingest
 * (malformed sidecar set aside as `.ingest.json.bad`, or already consumed as
 * `.ingest.json.done`) are renamed back to `.ingest.json` and re-swept with the
 * current logic, then the membership index is rebuilt. Idempotent: re-running
 * skips tracks already recorded (ingestAlbum de-dups by exact path).
 */
import { readdirSync, renameSync } from 'node:fs';
import { join, normalize } from 'node:path';
import type { Db } from './db';
import { processIngestSidecars } from './ingest';
import { rebuildMembership } from './pool-membership';
import type { SubsonicClient } from './subsonic';

function musicRoot(): string {
  return process.env.MUSIC_ROOT ?? '/music';
}

const RESTORE_RE = /\.ingest\.json\.(bad|done)$/;

/** Find `.ingest.json.bad` (+ `.done` when includeDone) under shared/. */
function findRestorable(root: string, includeDone: boolean): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && (e.name === '.ingest.json.bad' || (includeDone && e.name === '.ingest.json.done')))
        out.push(full);
    }
  };
  walk(join(normalize(root), 'shared'));
  return out;
}

/** Rename matching set-aside sidecars back to `.ingest.json`. Returns the restored paths. */
export function restoreSidecars(root: string, opts: { includeDone: boolean }): string[] {
  const restored: string[] = [];
  for (const full of findRestorable(root, opts.includeDone)) {
    const target = full.replace(RESTORE_RE, '.ingest.json');
    try { renameSync(full, target); restored.push(target); } catch { /* best-effort */ }
  }
  return restored;
}

export interface BackfillResult {
  restored: number;
  processed: number;
  inserted: number;
  skipped: number;
  failed: number;
  dryRun: boolean;
}

/** Restore failed/consumed sidecars, re-sweep, and rebuild membership. */
export async function runBackfill(
  db: Db,
  client: SubsonicClient,
  opts: { dryRun?: boolean; includeDone?: boolean } = {}
): Promise<BackfillResult> {
  const root = musicRoot();
  const includeDone = opts.includeDone ?? true;

  if (opts.dryRun) {
    const restorable = findRestorable(root, includeDone).length;
    return { restored: restorable, processed: 0, inserted: 0, skipped: 0, failed: 0, dryRun: true };
  }

  const restored = restoreSidecars(root, { includeDone });
  const sweep = processIngestSidecars(db);
  await rebuildMembership(db, client);
  return {
    restored: restored.length,
    processed: sweep.processed,
    inserted: sweep.inserted,
    skipped: sweep.skipped,
    failed: sweep.failed,
    dryRun: false
  };
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/lib/server/cd-backfill.test.ts`
Expected: PASS (all 5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/cd-backfill.ts src/lib/server/cd-backfill.test.ts
git commit -m "feat(ingest): cd backfill — restore failed sidecars, re-sweep, rebuild index

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 6: Admin route — `POST /api/admin/cd-backfill`

**Files:**
- Create: `src/routes/api/admin/cd-backfill/+server.ts`

- [ ] **Step 1: Implement the route**

Create `src/routes/api/admin/cd-backfill/+server.ts`:

```ts
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { runBackfill } from '$lib/server/cd-backfill';
import { adminSubsonic } from '$lib/server/pool-membership';

/**
 * Admin-only CD ingest repair: restore set-aside sidecars (.bad/.done), re-sweep
 * them, and rebuild pool membership. `?dryRun=1` reports without changing state.
 * Response: { restored, processed, inserted, skipped, failed, dryRun }.
 */
export const POST: RequestHandler = async ({ locals, url }) => {
  requireAdmin(locals.user);
  const dryRun = url.searchParams.get('dryRun') === '1';
  const result = await runBackfill(getDb(), adminSubsonic(), { dryRun });
  return json(result);
};
```

- [ ] **Step 2: Verify `requireAdmin` signature**

Run: `grep -n "export function requireAdmin" src/lib/server/admin-guard.ts`
Expected: a function taking `locals.user` (or the user) and throwing `error(403)` for non-admins. If it takes the whole `locals` instead of `locals.user`, adjust the call to match (mirror an existing caller such as `src/routes/api/admin/stats/+server.ts:8`).

- [ ] **Step 3: Typecheck**

Run: `npm run check`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add src/routes/api/admin/cd-backfill/+server.ts
git commit -m "feat(admin): POST /api/admin/cd-backfill to repair CD ingestion

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 7: Raise the browse album cap

**Files:**
- Modify: `src/lib/server/pool-browse.ts:59` (`listAccessibleAlbums` default `max`)

- [ ] **Step 1: Raise the cap and log when hit**

In `src/lib/server/pool-browse.ts`, change `listAccessibleAlbums` (lines 59-68) to:

```ts
export async function listAccessibleAlbums(client: SubsonicClient, max = 10000): Promise<SubsonicAlbum[]> {
  const PAGE = 500;
  const out: SubsonicAlbum[] = [];
  for (let offset = 0; offset < max; offset += PAGE) {
    const page = await client.getAlbumList('alphabeticalByName', PAGE, offset);
    out.push(...page);
    if (page.length < PAGE) break;
  }
  if (out.length >= max) console.warn(`pool-browse: hit album cap (${max}); some albums may be missing from the pool view`);
  return out;
}
```

(`rebuildMembership` in Task 2 already pages with no cap, so the index covers the full library regardless.)

- [ ] **Step 2: Run the browse tests + typecheck**

Run: `npx vitest run src/lib/server/pool-browse.test.ts && npm run check`
Expected: PASS, no type errors.

- [ ] **Step 3: Commit**

```bash
git add src/lib/server/pool-browse.ts
git commit -m "fix(pool): raise accessible-album cap to 10000 and log when hit

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 8: Full suite, typecheck, and manual verification

- [ ] **Step 1: Run the whole unit suite**

Run: `npm test`
Expected: all tests pass (new `pool-membership`, `cd-backfill`; updated `pool-browse`; unchanged `ingest`, `shared-pool`).

- [ ] **Step 2: Typecheck the whole project**

Run: `npm run check`
Expected: no errors.

- [ ] **Step 3: Manual verification notes (record results in the PR description)**

On the prod host after deploy:
1. Trigger a dry run: `curl -sS -X POST -b "<admin session cookie>" 'https://<host>/api/admin/cd-backfill?dryRun=1'` → confirm `restored` matches the count of `.ingest.json.bad`/`.done` under `shared/`.
2. Run for real: `curl -sS -X POST -b "<admin session cookie>" 'https://<host>/api/admin/cd-backfill'` → note `inserted`/`failed`.
3. Open the app → **Shared Pool**: the previously-missing CDs now appear, CD-badged. Open **Library → All**: the CD copies are no longer duplicated there.
4. Any disc still missing after backfill → its files are not under `shared/` (ripper wrote elsewhere) — out of scope, fix ripper placement.

- [ ] **Step 4: Final commit (if any verification fixups were needed)**

```bash
git add -A
git commit -m "chore: cd pool membership verification fixups

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Self-Review (completed by plan author)

- **Spec coverage:** §1 pool-membership → Task 2; §2 migration v13 → Task 1; §3 rebuild triggers (sweep + TTL net) → Task 4 + `ensureMembershipFresh` in Task 2/3; §4 pool-browse id-based → Task 3; §5 backfill → Tasks 5+6; §6 duplicates (no album-MBID dedup; shared/personal split fixes dupes) → covered by Task 3 behavior, asserted in Task 8 step 3; out-of-scope cap → Task 7. All covered.
- **Type consistency:** `Membership { sharedIds, cdIds }`, `rebuildMembership(db, client?) → {albums,shared,cd}`, `getMembership(db) → Membership`, `partitionAlbums(albums, Set<string>)`, `runBackfill(db, client, opts) → BackfillResult` — names/shapes consistent across Tasks 2–6.
- **Placeholders:** none — every code step shows complete code; the one grep-and-adapt step (Task 6 Step 2) names the exact reference caller.
- **Deviations** from spec documented in the header (no `uploaders_json` column; admin route instead of script).
