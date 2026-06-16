# Agent & contributor orientation — read this first

This file orients an AI coding agent (or a new human contributor) picking up Flipside. It
records what the rest of the docs don't: the architecture in one screen, the rules that are
enforced by CI, and the traps that have cost real time. For environment setup and commands,
see [CONTRIBUTING.md](CONTRIBUTING.md); for design rationale, see [docs/design/](docs/design/).

## What this is

Flipside is a self-hosted multi-user music PWA built as a **companion over stock
[Navidrome](https://www.navidrome.org/)** — never a fork. Navidrome runs unmodified and
version-pinned, on an internal network only; Flipside is the sole public surface and talks to
Navidrome over its Subsonic API (playback) and internal admin API (provisioning). Each app
user is paired 1:1 with an auto-provisioned, non-admin Navidrome account whose credentials are
AES-256-GCM encrypted at rest.

- Full system design: `docs/design/specs/2026-06-10-music-system-design.md`
- Per-phase implementation plans: `docs/design/plans/`
- Architecture summary: `docs/architecture.md`
- End-user features: `docs/user-guide.md` · Release history: `CHANGELOG.md`

Stack: SvelteKit 2 / Svelte 5 (TypeScript), better-sqlite3, argon2, Vitest + Playwright;
deployed as Caddy → companion (Node) → Navidrome via Docker Compose.

## The player — handle with care

The playback engine was **rearchitected** after a patch-accretion incident: read
`docs/notes/player-postmortem.md` before touching anything in `src/lib/player/`. Rules
(CI-enforced by `scripts/check-player-invariants.sh`):

- Only `controller.ts` (and `fakes.ts` in tests) may touch audio elements or MediaSession.
- Element events flow **down**; UI never commands the element directly.
- New playback behavior = a controller method + tests behind the StorePort — not an ad-hoc patch.
- The manual release gate for player changes is `docs/design/notes/player-acceptance.md`
  (run on a real iPhone). Lock-screen/iOS behavior has bitten repeatedly: positionState,
  handler re-registration, swap ordering, and orphaned-element force-pause each exist for a
  specific live bug and each has a named regression test. Don't delete them casually.

## Schema migrations (don't corrupt a shipped DB)

Schema lives in `src/lib/server/db.ts` as numbered `if (v < N)` blocks guarded by
`user_version`. **Never** add columns/tables to an already-shipped migration block — a DB
already at that version won't re-run it. New schema = a **new** `if (v < N+1)` block. Bump the
`db.pragma('user_version = N')` and the `db.test.ts` assertions together. Keep migrations
**additive** (new tables / `ADD COLUMN`) so blue-green deploys can run two versions against the
shared DB during cut-over (WAL + `busy_timeout` make that safe). When several changes land in
parallel, assign migration numbers up front to avoid collisions.

## Gates before every commit

`npm test`, `npm run check` (0 errors), `npm run build`, `npm run test:e2e`,
`scripts/check-player-invariants.sh`, and an emoji sweep of `src/`. Run **`npm run build`**, not
just test + check: a SvelteKit `+server.ts` may only export HTTP verbs (GET/POST/…); exporting a
helper from a route file passes check/tests but fails the build — put shared logic in a
`$lib/server` module instead.

## Conventions (binding)

- **No full-colour emojis anywhere.** UI uses monochrome SVG icons (`src/lib/components/Icon.svelte`);
  docs use plain text. Glass dark theme (`src/app.css` tokens; `.glass-solid` for overlays).
  Spotify is the UX reference point.
- **Security-first.** Invite-only signup is non-negotiable; prefer filesystem sidecars over new
  public endpoints for same-host service-to-service integration (a public ingest endpoint was
  built then deliberately removed as needless attack surface — don't reintroduce it).
- Favourites are **native Navidrome stars** (`star`/`unstar`/`getStarred2`), per-user by
  construction since every call uses the member's own paired account — don't build a parallel
  likes table.

## Trap list (each cost real time)

- SvelteKit CSP must live in `svelte.config.js` `kit.csp` (nonces) — a plain header kills
  hydration and every button silently dies.
- adapter-node default `BODY_SIZE_LIMIT` (512KB) breaks uploads; Compose sets it to `600M`.
- `ORIGIN` must exactly match the browser URL or logins 403 silently. Secure cookies require an
  https `ORIGIN`; production boot refuses an http `ORIGIN` without `ALLOW_HTTP_ORIGIN=true`.
- The Navidrome internal admin API is version-pinned knowledge: `docs/navidrome-api-reference.md`
  (verified against 0.58; list-first library resolution for 0.61 — never trust a create
  response's ids). Subsonic `path` is fake without `ND_SUBSONIC_DEFAULTREPORTREALPATH=true` plus
  the per-player "Report Real Path" flag on existing player records.
- Browse de-dup lives in `src/lib/dedupe.ts` (`songKey`/`albumKey`/`dedupeSongs`/`dedupeAlbums`):
  collapses duplicate songs/albums (incl. different-quality copies) to the highest-quality copy,
  applied in pool-browse, `library/all`, `album/[id]`, and search. **Personal libraries are never
  deduped.** Shared-pool membership is decided by `file_provenance` rows under `shared/`, matched
  to visible albums by case-insensitive `artist|album` key — not by Subsonic `musicFolderId`.
- Streaming quality is Navidrome transcoding on demand: `streamUrl(id, {format, maxBitRate})`
  (`format=raw` for lossless, `mp3`+bitrate for tiers); per-user `users.stream_quality` with a
  per-request `?q=` override. No pre-rendered files needed.
- Cover-fetch (`src/lib/server/artwork-fetch.ts`, admin-only) uses Cover Art Archive via
  MusicBrainz (≤1 req/s, descriptive User-Agent required) with an optional Last.fm fallback gated
  on `LASTFM_API_KEY`. Non-destructive: writes a folder `cover.jpg` Navidrome picks up on scan.

## How features were built (works well, optional)

Phase workflow: brainstorm → spec update → written plan (`docs/design/plans/`) → implementation
with disjoint file ownership → two-stage review (spec compliance, then quality) → a final
integration review on the most capable model before merge. The final reviews repeatedly caught
what unit suites missed (they test against fakes; add real-wiring probes). When parallelizing,
assign disjoint files explicitly and assign migration numbers up front.
