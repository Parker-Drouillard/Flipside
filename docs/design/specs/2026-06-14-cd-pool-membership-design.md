# Path-based shared-pool membership + CD backfill

**Date:** 2026-06-14
**Status:** Approved (design)

## Problem

Ripped CDs that should appear in the Shared Pool (CD-badged) instead show up in
users' personal **Library** view, and some albums appear duplicated. Root cause
confirmed as **two** independent failures, both surfacing identically:

1. **Misfiled despite provenance.** Pool/CD membership is decided by a fuzzy
   metadata join — `albumKey = lower(trim(artist)) | lower(trim(album))`
   (`pool-browse.ts:31,49,105`) — comparing the FLAC's embedded tags (what
   Navidrome reports) against the sidecar's `artist`/`album` strings. Any drift
   (Various-Artists comps, `(Disc 1)` suffixes, unicode/punctuation) breaks the
   join, so the album falls into the viewer's Library bucket
   (`partitionAlbums`).
2. **No provenance.** Ingest never recorded the disc (malformed `.ingest.json` →
   `.bad`, dedup-skipped, or written outside `shared/`). With no `source='cd'`
   row it can't match the join either → also Library.

**Duplicates:** the same logical album indexed by Navidrome under 2+ identities
(disc suffixes, inconsistent album-artist), or a personal-upload copy in
`users/<me>/` sitting alongside the CD copy in `shared/` — today both copies
land in Library and look like a dupe.

The architectural weakness: the code discards the stable signal it has — the
**file path** (`shared/…` is the literal ground truth for pool membership) — and
relies on brittle tag strings instead.

## Approach (chosen: path-based membership + backfill)

The shared pool **is** the `shared/` subtree. Decide membership by where a
track's file lives, read from Navidrome's reported `song.path` — never from tag
strings. Demote provenance (`source='cd'`) to **attribution only**: it decides
the CD badge and uploader, not whether an album is in the pool.

This fixes **both** root causes at once: any album whose files are under
`shared/` lands in the pool regardless of tag drift *or* whether ingest recorded
provenance. It also resolves the shared-vs-personal duplicate: the `shared/`
copy moves into the pool, leaving only the personal copy in Library.

### Prerequisite already met

Navidrome runs with `Subsonic.DefaultReportRealPath=true` (already required by
`shared-pool.ts` — `treeRelative`/`isSharedSong`), so `song.path` is the real
absolute path under the music root. `getAlbum(id)` returns `song[]` with
`.path`; `search3` matches tags not paths, so `getAlbum` is the only reliable
path→album correlation.

## Components

### 1. `src/lib/server/pool-membership.ts` (new)

Builds and persists a membership index keyed by Navidrome **album id**.

- Uses an **admin** Subsonic client (`NAVIDROME_URL`, `ND_ADMIN_USER`,
  `ND_ADMIN_PASS` — same construction as `scan-queue.ts:13`) so it sees the
  whole tree including every user's `shared/` files.
- Walks the album list (`getAlbumList('alphabeticalByName', …)`), and for each
  album calls `getAlbum(id)` to read `song[].path`.
  - `shared` = at least one track path is under `<MUSIC_ROOT>/shared/`
    (reuse the `treeRelative(...).startsWith('shared/')` test from
    `shared-pool.ts`, factored into a shared helper).
  - `cd` = at least one of that album's shared track paths has a
    `file_provenance` row with `source='cd'` (exact `file_path` match).
  - `uploaders` = distinct `acting_username` over those shared paths' provenance
    rows (for the existing uploader chips).
- Writes the result to the new `pool_album` table (replace-all within a
  transaction), stamping `refreshed_at`.

Exports:
- `rebuildMembership(db, client?)` — performs the walk and rewrites `pool_album`;
  defaults to an admin client. Returns `{ albums, shared, cd }` counts.
- `getMembership(db)` — reads `pool_album` into
  `{ sharedIds: Set<string>, cdIds: Set<string>, albumUploaders: Record<string,string[]> }`
  (uploaders keyed by album id).

### 2. Migration v13 — `pool_album` table

```sql
CREATE TABLE IF NOT EXISTS pool_album (
  nd_album_id   TEXT PRIMARY KEY,
  is_cd         INTEGER NOT NULL DEFAULT 0,
  uploaders_json TEXT NOT NULL DEFAULT '[]',
  refreshed_at  TEXT NOT NULL
);
```

Added to `migrate()` in `src/lib/server/db.ts` behind `if (v < 13)`, and
`user_version` bumped to 13. DB-backed so the index survives restarts and is
shared across the blue-green pair (both instances point at the same
`companion.db`).

### 3. Rebuild triggers (not per-request)

- **After sweeps:** `processIngestSidecars` already runs on boot + every 5 min
  (`startIngestSweep`). When a sweep cycle changes provenance
  (`inserted > 0` or any `.bad`/`.done` rename), call `rebuildMembership`.
- **On demand:** the backfill tool (below) forces a rebuild.
- **TTL safety-net:** if `getMembership` finds `pool_album` empty or the newest
  `refreshed_at` older than a threshold (e.g. 24h), the next browse request
  triggers a background rebuild (does not block the response; serves current/
  empty data until it lands).

Between rebuilds, browse reads `pool_album` directly → **zero extra Navidrome
calls per page load**. The ~N `getAlbum` calls happen only during a rebuild.

### 4. `src/lib/server/pool-browse.ts` changes

Switch membership from `albumKey` string-matching to album-id lookup:

- `sharedPoolMeta(db)` → reads `getMembership(db)` instead of walking
  provenance + building `albumKey` sets. Returns id sets.
- `partitionAlbums(albums, membership)` → `membership.sharedIds.has(a.id)`
  instead of `sharedKeys.has(albumKey(a.artist, a.name))`.
- `listSharedAlbums` → `cdAlbumIds` from `membership.cdIds`; `albumUploaders`
  keyed by album id.
- `listLibraryAlbums` → accessible albums whose id is **not** in
  `membership.sharedIds`.
- `albumKey` stays exported and is still used as the **dedup** key only
  (`dedupeAlbums`).

`buildAlbumUploaders` (currently keyed by `albumKey`) moves to album-id keying
inside `pool-membership` (it now has album ids available).

### 5. Backfill / re-sweep tool — `scripts/cd-backfill.ts`

A one-shot script runnable on the prod host (`node` or `tsx`, matching existing
`scripts/` conventions). Steps:

1. **Reprocess failed sidecars.** Find `.ingest.json.bad` and `.ingest.json.done`
   under `<MUSIC_ROOT>/shared`, rename each back to `.ingest.json`, then run
   `processIngestSidecars(db)` so they get another pass with current logic.
   (`.done` reprocessing is idempotent — `ingestAlbum` skips exact-path rows.)
2. **Report** per disc: provenance rows written, skipped (with reason:
   already-present vs. equal-or-lower-quality duplicate), still-malformed
   (re-set-aside as `.bad`). Summarize totals.
3. **Force a membership rebuild** (`rebuildMembership`) at the end.

`--dry-run` flag: report what would happen without renaming/writing.

This repairs the **existing** missing CDs, not just future rips. Note: path-based
membership already surfaces shared-but-unprovenanced discs in the pool; the
backfill's job is to restore the **CD badge + attribution + dedup record** for
those discs.

### 6. Duplicates

- Shared-vs-personal duplication: resolved by path-based membership (no code
  beyond §4).
- Genuine same-key dupes within a view: `dedupeAlbums` already collapses by
  `albumKey`. **No change.**
- **Not doing** album-MBID dedup: `SubsonicAlbum` exposes no MBID field, and
  multi-disc `(Disc 1)/(Disc 2)` are genuinely distinct and should remain
  separate. (YAGNI.)

## Out of scope

- Discs whose files are **not** under `shared/` (ripper wrote to the wrong
  location). Path-based membership correctly excludes them; this is a
  ripper/ops fix, flagged but not solved here.
- The 2000-album cap (`listAccessibleAlbums`, `pool-browse.ts:59`) — if the
  library exceeds it, both the index walk and browse miss late-alphabet albums.
  The implementation plan will raise/parameterize it; not a design decision.

## Testing

- **Unit (`pool-membership.test.ts`):** classification from synthetic `getAlbum`
  path fixtures — album entirely under `shared/` → shared; under `users/` → not
  shared; mixed → shared; CD-badge set only when a shared path has a
  `source='cd'` provenance row. `pool_album` write→read round-trip.
- **Unit (`pool-browse.test.ts`, updated):** `partitionAlbums` by id set;
  `listSharedAlbums`/`listLibraryAlbums` against a stubbed membership + Subsonic
  client.
- **Unit (`ingest.test.ts`, extended):** backfill reprocesses a `.bad` (now
  parseable) into provenance and a dedup-skip stays skipped.
- Existing `pool-browse.test.ts` / `ingest.test.ts` updated to the new
  membership path.

## Risks

- **Rebuild cost:** up to ~N `getAlbum` calls against Navidrome per rebuild
  (N = album count, ≤ the cap). Bounded by running on triggers, not per request.
  Acceptable for a self-hosted library; revisit with incremental resolution only
  if it proves heavy.
- **Stale index:** between rebuilds a freshly-ripped disc isn't in the pool
  until the next sweep-triggered rebuild (≤5 min, same latency as today's
  sidecar pickup). Acceptable.
- **Admin credentials in the sweep:** the rebuild needs `ND_ADMIN_*`; already
  present in the deployment (used by `scan-queue.ts`).
