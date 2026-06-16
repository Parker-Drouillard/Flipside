# Self-Hosted Adaptive Music System — Design

**Date:** 2026-06-10
**Status:** Approved pending final review
**Working name:** `flipside` (repo working title; a public-facing name is chosen as a Phase 4 release task and does not affect this design)

## 1. Overview

A self-hosted, multi-user music system built as a **companion service on top of stock Navidrome**. Users interact exclusively with a custom PWA (web + iOS/Android home-screen install). Navidrome runs unmodified as an invisible engine for scanning, metadata, and streaming.

The headline feature is **stations**: endless, per-playlist adaptive queues trained by like/dislike feedback scoped to each station (the "iPod Genius / Pandora" model), with bias toward learned favorites that deliberately never collapses into a short loop.

The project will be published on GitHub for others to self-host.

### Goals

1. A good PWA music player (browse, queue, lock-screen playback on iOS).
2. Adaptive stations with per-station like/dislike feedback and tunable exploration.
3. In-UI uploads stored per-user, with quotas.
4. Fully automated per-user provisioning (no SSH or manual folder/library setup).
5. Invite-only signup; no open registration.
6. Private per-user libraries plus an opt-in shared pool, with two-way track sharing.
7. Production-quality security; publishable open-source repo with docs an LLM can navigate.

### Non-goals (v1)

- Native iOS/Android apps, CarPlay, Siri.
- Offline download sync (PWA caching is best-effort only).
- Music *acquisition* (Lidarr/Soulseek/ListenBrainz discovery) — possible later phase.
- Archive (zip) uploads.
- Modifying or forking Navidrome itself.
- Audio-content similarity analysis (Essentia/bliss) — designed-for later upgrade, not v1.

### Key decisions (from brainstorming)

| Decision | Choice |
|---|---|
| UI strategy | One custom PWA is the only user-facing UI; no Navidrome fork |
| iOS strategy | PWA (no Apple developer fee; accepted limits: no CarPlay/Siri, weak offline) |
| Scale target | Friends & family, 5–20 users |
| Library model | Private per-user + opt-in shared pool |
| Hosting | User's home server, exposed publicly at go-live (Cloudflare Tunnel recommended) |
| Build order | Player → stations (single-user) → multi-user/invites → go-live |
| Stack | SvelteKit PWA + Node companion backend + SQLite; Docker Compose; Caddy |

## 2. Architecture

Three services in one Docker Compose stack:

```
                  ┌──────────────────────────────────────────────┐
                  │  Home server (Docker Compose)                │
Phone PWA ──┐     │  ┌───────┐     ┌───────────────────────┐     │
            ├──►  │  │ Caddy │ ──► │ Companion (SvelteKit) │     │
Desktop ────┘     │  │ (TLS) │     │  PWA · auth · invites │     │
                  │  └───────┘     │  stations · uploads   │     │
                  │                │  SQLite               │     │
                  │                └─────────┬─────────────┘     │
                  │                          │ Subsonic API      │
                  │                          │ + native admin API│
                  │                ┌─────────▼─────────────┐     │
                  │                │ Navidrome (pinned)    │     │
                  │                └─────────┬─────────────┘     │
                  │   /music/users/<name>/   ▼   /music/shared/  │
                  └──────────────────────────────────────────────┘
```

- **Caddy**: TLS termination, HTTPS-only (HTTP redirects), HSTS, routes all public traffic to the companion. Navidrome is reachable only on the internal Docker network (plus optional LAN bind for admin use).
- **Companion**: the single public application. Serves the PWA; owns accounts, sessions, invites, station engine, uploads, provisioning, quotas. State in SQLite.
- **Navidrome**: stock, version-pinned. Scans `/music`, streams/transcodes audio, stores global per-user play counts, 5-star ratings, and loved flags via paired accounts.
- **Streaming path**: browser → companion → Navidrome (thin proxy). Keeps Navidrome private and auth in one place; negligible overhead at target scale.

**Account pairing.** Each companion user maps 1:1 to a non-admin Navidrome user created at invite redemption, with a generated machine password (encrypted at rest) the human never needs. Optional escape hatch: the UI can reveal paired Subsonic credentials so users may use off-the-shelf Subsonic clients.

**Provisioning flow (invite redemption):** create companion user → create Navidrome user (admin API) → create `/music/users/<name>/` → register it as a Navidrome library (admin API) → grant the paired user access to it and to the shared library. Transactional: any failure rolls back completed steps.

**Failure posture:** Navidrome down → companion shows a clear "library engine offline" state with retry/backoff. Companion down → service down (acceptable at this scale). Station engine error → playback degrades to shuffle; music never stops because the smart part failed.

**Known risk (accepted):** user/library provisioning uses Navidrome's *native* admin REST API, which is internal and not covered by stability guarantees. Mitigations: Navidrome version pinned in compose; provisioning calls isolated behind one small adapter module; integration tests against the pinned version run in CI so upgrades are deliberate.

## 3. Companion data model (SQLite)

- **users** — username, argon2 password hash, role (`admin`/`member`), storage quota bytes, paired Navidrome user ID, encrypted Navidrome machine password, library path, created/disabled timestamps.
- **sessions** — token hash, user, device label, created/last-seen, revocable per device.
- **invites** — crypto-random token (hashed at rest), created-by, expiry (default 7 days), used-by/used-at, revoked flag. Admin-only minting; every mint/redeem/revoke audit-logged.
- **stations** — owner, name, exploration temperature, include-shared flag, active flag, created-at.
- **station_feedback** — append-only: station, track ref, action (`like` / `dislike` / `skip` / `completed`), timestamp. The source of truth for training; explicit votes dominate passive signals (completed = faint positive, unvoted skip = faint negative).
- **station_scores** — derived cache of per-(station, track) score + confidence; fully rebuildable from `station_feedback`.
- **file_provenance** — append-only file history: file path, track identity (MusicBrainz/tags), action (`upload` / `share` / `claim` / `admin_remove`), acting username (retained as text so records survive account deletion), source path (for copies), timestamp. Source of truth for "where did this file come from?"

**Track references** store Navidrome track ID **plus** MusicBrainz ID when present (fallback identity: artist + title + album tags) so feedback survives rescans, file moves, and personal↔shared hardlinking. Re-linking runs after scans.

**Division of state:** files and music metadata live in Navidrome (companion queries via Subsonic browse/search). Global play counts / star ratings / loved live in Navidrome per paired user (keeps external Subsonic clients consistent). The companion stores only what Navidrome cannot: accounts, invites, stations, per-station feedback/scores, quotas.

**On-disk layout:**

```
/music/
  shared/              ← "Shared" library (all users granted)
  users/<username>/    ← personal library (only that user granted)
```

## 3a. Design language

The UI aesthetic across the entire PWA (added 2026-06-10 by owner decision):

- **Glass dark theme** (glassmorphism): dark base palette with translucent, blurred
  panels (`backdrop-filter: blur`), subtle borders/highlights for depth, restrained
  accent color. Clean, modern, easy to use; generous spacing, no visual clutter.
- **No full-colour emojis** anywhere — UI controls use monochrome SVG icons (play,
  pause, skip, add-to-queue, thumbs up/down); docs use plain text.
- Styling is centralized (shared CSS custom properties / utility classes), not ad-hoc
  inline styles, so the theme is consistent and adjustable in one place.
- Phase 1 shipped with placeholder inline styles and emoji glyph buttons; the Phase 2
  plan includes a restyle pass bringing all existing screens onto this design language.

## 3b. Phase 5 UX additions (owner decisions, 2026-06-11, from live acceptance)

- **Navigation:** mobile gets a bottom tab bar (Home, Library, Search, Account);
  desktop a slim top bar with an account dropdown (username, Admin, Sign out — logout
  is never one tap away). The working-title brand text is removed from the chrome.
  Library is a hub page: Albums, Artists, Playlists, Stations.
- **Now Playing sheet:** tapping the mini player bar expands a full-screen player
  (large artwork, title/artist, seek bar, transport, thumbs in station mode),
  Spotify-style; swipe-down/close collapses it.
- **Votes are reversible:** tapping the active thumb retracts the vote (the feedback
  row is deleted; scores recompute). Vote state is cached per track in the session so
  navigating back shows and allows undoing an earlier vote. Dislike still skips.
- **Station from song:** any song row can start "<Title> Radio" — a new station seeded
  with a like on that track, playing immediately.
- **Playlists:** classic playlists stored in Navidrome via the Subsonic playlist API
  (create/rename/delete, add/remove tracks, play) — visible to external Subsonic
  clients as well. Distinct from stations (no learning).
- **Browse surfaces:** an all-albums page (alphabetical, paged), genre browsing, and a
  home page with multiple launch points: your stations, recently added, recently
  played, random albums (refreshable), genres.

- **Playlist suggestions:** playlist detail pages end with a "Suggested" section —
  shared-pool tracks ranked by vibe match against the playlist's artist/genre/decade
  profile; per-user setting (default on) disables it.
- **Two-factor authentication:** opt-in TOTP per account (authenticator app, QR
  enrolment, code verified at login); secrets encrypted at rest like paired credentials.

## 4. Station engine

**Model.** A station is an endless queue served one track at a time; the now-playing UI shows like/dislike scoped to the active station. Dislike also skips.

**Scoring.** Per (station, track): Beta-style like/dislike tally giving a score *and* a confidence; exponential recency weighting so taste can drift; passive signals weighted far below explicit votes. Unrated tracks start neutral.

**Generalization.** Feedback propagates at reduced strength to tracks sharing artist (strongest), then genre and era/decade (weaker), so the station learns a *neighborhood*, not just individual songs. Designed seam for a later audio-similarity upgrade (e.g., Essentia embeddings) without schema change.

**Selection.** Weighted random draw over the candidate pool, score-biased via a per-station exploration temperature (default mid-range). Guardrails: no repeat within last ~30 plays; no same artist back-to-back; probability floor so unrated tracks keep surfacing (anti-loop guarantee); tracks with strong accumulated dislikes are excluded from *that station only*.

**Candidate pool.** Owner's library, plus shared pool when the station opts in; duplicates (same song in personal + shared) deduped by track identity.

**Cold start.** New stations sample near-uniformly; bias emerges as feedback accumulates — noticeable within a session or two via artist/genre propagation.

## 5. Uploads & library management

**Pipeline:** PWA file pick / drag-drop (mobile-capable) → type check (mp3/flac/m4a/ogg/opus) → size + quota check **before** accepting bytes → write to temp area → validate by magic bytes (never extension) → read tags → file to `Artist/Album/track.ext` under the user's chosen destination (personal or shared) → targeted Navidrome rescan → visible in seconds. Atomic: temp-then-move, so interrupted uploads never leave partial files. Untagged/poorly tagged files get a minimal in-UI tag-fix step before filing.

**Two-way sharing via real copies:**
- *Share*: the file is **copied** from the user's library into `shared/`.
- *Claim*: the file is **copied** from `shared/` into the user's library.
- Copies are fully independent files: deleting a user account (and their folder) never affects the shared pool or other users, and tag edits on one copy never bleed into another. The disk cost of duplication is accepted at this scale. Station feedback follows song identity (MusicBrainz/tag fallback), not file path.

**Deduplication policy** — dedup applies only to the shared pool, never to personal libraries:
- *Personal uploads are never deduplicated or blocked.* A user may upload anything to their own library even if an identical track already exists in shared or in another user's library. Your library is entirely yours.
- *The shared pool is deduplicated on entry.* When a user shares a track whose identity (MusicBrainz ID, tag fallback) already exists in `shared/`, no second copy is created — the share resolves to the existing shared file, the user is told it was already there, and the share is still recorded in provenance (so "who tried to share what" remains traceable).
- *Display dedup:* when the same song exists in both a user's library and shared, browsing and station queues show it once (preferring the personal copy).

**Provenance tracking.** Every file's origin and movement is recorded (see `file_provenance`, §3): who originally uploaded it, who copied it where, and when. The admin panel can answer "where did this file come from?" for any track — original uploader, full copy chain, timestamps. Provenance records outlive account deletion (the username is retained in the record) so traceability survives user removal.

**Quotas:** default 50GB per user, admin-adjustable. You pay for the bytes you place: uploads to your library, files you share into the pool, and shared songs you claim into your library all count against your quota. Admin panel: per-user storage overview, quota edits, remove files from shared (logged in provenance).

**Path safety:** all tag-derived path segments sanitized (no traversal, no reserved characters); uploads are never executed or served raw — audio is only ever streamed back out through Navidrome.

## 6. Security

- **Signup:** invite-only; no open registration endpoint exists. Tokens are single-use, crypto-random, hashed at rest, 7-day expiry, revocable, audit-logged.
- **Auth:** argon2 password hashing; sessions as httpOnly + Secure + SameSite cookies (nothing in localStorage); per-IP and per-account login rate limiting; per-device session list with revocation.
- **Blast radius:** Navidrome never internet-reachable; paired accounts are non-admin and scoped to their own library + shared, so a compromised user session can touch only that user's data. The single Navidrome admin credential (provisioning only) is encrypted at rest, key via environment secret.
- **Uploads** are the riskiest surface: content-sniffed types, sanitized paths, pre-flight size/quota, no archive handling in v1, atomic writes.
- **Transport:** HTTPS-only via Caddy with auto-renewing certs, HSTS, strict Content-Security-Policy on the PWA.
- **Go-live path:** Cloudflare Tunnel recommended — hides the home IP, opens no router ports, adds bot filtering/rate limiting. Caveat documented: sustained large-scale media streaming is a soft gray area on Cloudflare's free tier; a non-issue at 5–20 users.
- **Project hygiene:** `SECURITY.md` documents the threat model and reporting; CI runs dependency audits.

## 7. Open-source packaging & documentation

- **Setup:** clone → fill `.env` (3–4 values) → `docker compose up` → first-visit setup wizard creates the admin and wires Navidrome. No manual DB/config editing.
- **Releases:** versioned, prebuilt images; Navidrome version pinned in compose; upgrades are deliberate and CI-tested.
- **Docs:** README five-minute quickstart; `docs/` with installation, full configuration reference, architecture, backup/restore, troubleshooting; `SECURITY.md`; `CONTRIBUTING.md`.
- **LLM discoverability:** `llms.txt` index at repo root; docs as clean, self-contained markdown with explicit headings so search engines and AI assistants can answer setup questions accurately.

## 8. Error handling

- Uploads: atomic temp-then-move (§5).
- Provisioning: transactional with rollback of completed steps (§2).
- Navidrome unreachable: clear UI state, retry with backoff.
- Station engine failure: degrade to shuffle, log loudly, never halt playback.
- Backups: nightly SQLite snapshot to a configurable path; `station_scores` is a rebuildable cache, so the critical data is small (accounts, invites, stations, feedback history).

## 9. Testing

- **Unit:** station engine with seeded RNG — scoring math, recency weighting, generalization propagation, guardrails (no-repeat window, artist spacing, probability floor) — fully deterministic assertions.
- **Integration:** provisioning, uploads, rescan, and hardlink sharing against a **real pinned Navidrome container** in CI (this doubles as the early-warning system for the internal-API risk).
- **E2E:** Playwright smoke suite over critical flows — login, browse, play, vote, upload, invite redemption.
- **CI:** GitHub Actions runs all suites + dependency audit on every PR.

## 10. Build phases

1. **Player foundation** — PWA against existing Navidrome: login (single user), browse, search, queue, streaming with iOS lock-screen controls (Media Session API). *Usable daily-driver player.*
2. **Stations** — feedback schema, scoring, generalization, selection, station UI with like/dislike. Single user. *The headline feature.*
3. **Multi-user** — invites, automated provisioning, uploads + quotas, shared pool + hardlink sharing, admin panel.
4. **Go-live & release** — Cloudflare Tunnel, security hardening pass, backups, docs/`llms.txt`, public name, GitHub release with prebuilt images.

Each phase ends with something usable. Phases 2 and 3 each get their own implementation plan; this spec is the umbrella design.

## 11. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Navidrome native admin API changes between versions | Version pin; adapter module; CI integration tests against pinned version |
| Track IDs change on rescan/move | MusicBrainz ID + tag-fallback identity; post-scan re-link job |
| iOS PWA storage eviction | Documented limitation; streaming-first design; no offline promises in v1 |
| Shared copies duplicate disk usage | Accepted at target scale; admin storage overview makes usage visible |
| Cloudflare media-streaming ToS gray area | Documented; small scale; Tunnel optional, direct exposure also supported |
| Upload abuse by invited users | Quotas, content sniffing, rate limits, admin removal tools, audit log |
