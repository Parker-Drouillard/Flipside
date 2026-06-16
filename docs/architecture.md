# Architecture

A condensed technical reference. The full design rationale lives in
[docs/design/specs/2026-06-10-music-system-design.md](superpowers/specs/2026-06-10-music-system-design.md).
The verified Navidrome internal-API contract is in
[docs/navidrome-api-reference.md](navidrome-api-reference.md).

---

## Services

Three services in one Docker Compose stack.

```
phones / browsers
       |
       v
  [ Caddy ]  — TLS termination, HTTPS redirect, HSTS, reverse proxy
       |
       v
  [ Companion (this repo) ]  — SvelteKit PWA + Node server
    auth · sessions · invites · station engine
    uploads · shared pool · admin panel
    SQLite state
       |  Subsonic API + native admin API (internal network only)
       v
  [ Navidrome (stock, pinned 0.58.0) ]
    scanning · metadata · streaming · transcoding
    per-user play counts · ratings · loved flags
```

**Caddy** handles TLS with auto-renewing certificates. In development and local LAN
deployments it proxies plain HTTP. All public traffic reaches only the companion; Navidrome
is reachable exclusively on the internal Docker network (plus an optional loopback bind for
admin access via SSH tunnel).

**Companion** is the single public application. It owns all business logic: account
management, session cookies (httpOnly + Secure + SameSite), invite lifecycle, station engine,
file uploads, shared-pool operations, and user provisioning. State lives in a single SQLite
database managed by better-sqlite3 with WAL mode and foreign-key enforcement.

**Navidrome** runs unmodified and version-pinned. The companion communicates with it over two
APIs: the Subsonic protocol (browsing, search, streaming, scan status) and Navidrome's native
admin REST API (user/library provisioning — internal, not covered by stability guarantees).

---

## Account pairing

Each companion user maps 1:1 to a non-admin Navidrome user. The machine-generated Navidrome
password is AES-256-GCM encrypted at rest using `SECRET_KEY` and is never exposed to the
human user. The companion decrypts it at request time to authenticate Subsonic calls on
the user's behalf.

Streaming path: browser → companion proxy → Navidrome. This keeps Navidrome private and
auth in one place with negligible overhead at the target scale (5-20 users).

---

## Provisioning flow (invite redemption)

When a user follows an invite link and submits the signup form, the companion performs these
steps in order. Any failure rolls back completed steps and the invite is NOT consumed.

1. Create `MUSIC_ROOT/users/<username>/` on disk (companion-side path).
2. Create `MUSIC_ROOT/shared/` if it does not exist.
3. Create a non-admin Navidrome user with a machine-generated password (native admin API).
4. Find or create the Navidrome "Shared" library pointing at `ND_MUSIC_ROOT/shared`.
5. Create a Navidrome library for the user at `ND_MUSIC_ROOT/users/<username>`.
6. Assign the user access to exactly their library and the shared library.
7. Create the companion user row (argon2 password hash, encrypted Navidrome password, role,
   default quota).
8. Record `library_path`, consume the invite, write audit log — in one SQLite transaction.

---

## Station engine

A station is an endless adaptive queue served one track at a time.

**Scoring.** Per (station, track): a Beta-style like/dislike tally yields a score and a
confidence value. Recency weighting is exponential so taste can drift over time. Passive
signals (completed, unvoted skip) are weighted far below explicit votes. Unrated tracks
start neutral.

**Generalization.** Feedback propagates at reduced strength to tracks sharing the same artist
(strongest signal), then genre and era/decade (weaker). The station learns a neighborhood,
not just individual songs. The data model has a seam for a future audio-similarity upgrade
(Essentia embeddings) without schema change.

**Selection.** Weighted random draw over the candidate pool, score-biased via a per-station
exploration temperature (default 0.35). Guardrails: no repeat within the last 30 plays; no
same artist back-to-back; probability floor so unrated tracks keep surfacing; tracks with
strong accumulated dislikes are excluded from that station only.

**Candidate pool.** Up to 300 randomly sampled tracks from the user's accessible libraries,
plus up to 40 positively-scored tracks fetched by ID so favorites stay reachable even when
the random sample misses them.

**Cold start.** New stations sample near-uniformly. Bias emerges within a session or two as
feedback accumulates and propagates by artist and genre.

**Failure posture.** If the engine API returns an error, the player degrades to random
shuffle and the UI shows "station engine offline — shuffling". Music never stops because
the smart part failed.

---

## Upload and share/claim data flow

**Upload pipeline:** browser file picker or drag-drop → type check by magic bytes (never
extension: ID3/fLaC/OggS/ftyp) → size and quota check before accepting bytes → write to a
temp directory → validate with music-metadata → read tags → tag-fix step for untagged MP3s
(FLAC/M4A/OGG without tags are rejected) → file to `Artist/Album/track.ext` under the
destination → atomic rename into place → quota deducted in one SQLite transaction → scan
queued (debounced 3 s, then incremental global Navidrome scan).

**Share (personal → shared):** resolve the real file path via `ND_MUSIC_ROOT` strip; check
for an existing identical track in the shared pool by MusicBrainz ID or artist+title+album;
if duplicate, record provenance attempt and return; otherwise copy the file and write
provenance.

**Claim (shared → personal):** resolve the shared path; copy to the user's library path; write
provenance; deduct quota.

**Deduplication:** the shared pool is deduplicated on entry by MusicBrainz ID (preferred) or
artist+title+album fallback. Personal libraries are never deduplicated.

**Provenance:** every file action (upload, share, claim, admin_remove) is appended to the
`file_provenance` table including actor username, source path, size, and timestamp. Records
survive account deletion (usernames are stored as text).

**0.2.0 additions:**

- **Continuous auto-share.** `users.share_library_auto` backs the "Share your entire
  library" toggle. When on, each upload/claim also copies into the pool via
  `shareLocalFile()` (always through the duplicate check). The bulk one-shot job lives in
  `src/lib/server/share-library-job.ts` (imported by `api/pool/share-library` and by
  `api/account`, whose PATCH kicks it off when the toggle flips on). Whole-album claim is
  `POST /api/pool/claim-album`.
- **Browse de-duplication.** `src/lib/dedupe.ts` collapses duplicate songs/albums (incl.
  different-quality copies) to the highest-quality row across pool, library, album, and
  search views (`dedupeSongs`/`dedupeAlbums`; `albumKey` is re-exported by `pool-browse.ts`).
- **Pool view modes.** `src/lib/stores/viewPreferences.ts` (localStorage) drives grouping
  (Albums / Songs / Collections-by-uploader) and density (Large / Compact / Text), with
  `AlbumRow`/`SongRow` components and an `albumUploaders` map from `pool-browse.ts`. Pool
  cards/rows carry quick-add (claim) and quick-like (Navidrome star) actions.
- **Cover-fetch.** `src/lib/server/artwork-fetch.ts` + admin-only `POST /api/admin/fetch-covers`
  backfill missing pool art from Cover Art Archive (via MusicBrainz; optional Last.fm when
  `LASTFM_API_KEY` is set), writing a non-destructive folder `cover.jpg` and recording
  outcomes in `artwork_fetch` before triggering a scan.

**0.3.0 additions:**

- **Per-direction swipe (v9).** `users.swipe_left_action` / `swipe_right_action`
  (`none|add_library|favorite|queue`) replace the single action+direction; `swipe.ts`
  fires the matching handler per drag direction (old `swipe_action`/`swipe_direction` kept).
- **Cross-device resume (v10).** `playback_state` (one row/user, upserted) mirrors the
  current track + position + queue; `POST/GET /api/playback/state` (store syncs throttled +
  `sendBeacon` on pagehide). `ContinueListening.svelte` resumes from another device.
  `sessions.lifetime_days` + rolling renewal in `auth.ts`/`hooks.server.ts` back
  "remember me"; `/api/devices` (+ `[id]`) and `account/devices` list/revoke sessions.
- **Admin reporting.** `src/lib/server/admin-stats.ts` (`getAdminStats`) + the admin page
  dashboard: read-only aggregations over `play_events`/`sessions`/`users`.
- **Playback diagnostics (v11).** `src/lib/player/diagnostics.ts` beacons anomaly events
  (`stall`, `play_rejected`, `breaker`, `fetch_fail`) tagged with `document.visibilityState`
  via the controller's `onDiagnostic` hook + store calls; `POST /api/playback/diagnostics`
  → `playback_diagnostics`, surfaced in the admin dashboard.
- **Player fixes.** Finite-duration guards (`format.ts` `resolveDuration`/`fmt`) kill the
  NaN end-time + mid-track reset; `handleVisibilityVisible` silences the parked element to
  close the two-songs-at-once orphan. Mobile back stack + SvelteKit `snapshot` scroll
  restoration; an idempotent re-play guard (`playQueue` context key) avoids restarting the
  active album/playlist.

---

## Playback engine

The client-side player was rearchitected in June 2026 from a three-layer patch accumulation
(imperative pipeline + reactive reconciler `$effect` + raw element event handlers) into a
single-writer design. This section is the permanent reference for anyone touching the player.

### Data flow

```
consumers (9 pages, NowPlayingMark, SongActions)      Player.svelte (presentation only)
        | store intent methods                              | gestures -> controller methods
        v                                                   v
+------------ store.ts ---------------+   +-- PlaybackController (controller.ts) --+
| pure queue/session/vote/persist     |   | OWNS both audio elements + MediaSession|
| intent methods: mutate + emit +     |---> load/play/pause/seek/fade/swap/preload |
|   dispatch ONE command to ctrlr     | cmd| slot state machine (active/standby)   |
| peekAdvance/fetchNext = advance     |<---| asks port.peekAdvance on ended/fade   |
|   policy + circuit breaker          |port|                                        |
| _reflectPlaying(p): mutate+emit     |<---| element events reflected UP only       |
|   only - cannot dispatch commands   |   +----------------------------------------+
+-------------------------------------+                   | element events (DOWN only)
                                                          v
                                               <audio> A   <audio> B
```

State flows in one direction: intent methods on the store dispatch commands to the
controller; the controller drives elements and reflects results back via the `StorePort`
interface. No path flows back from elements to store commands.

### Three invariants (make the oscillation-loop class impossible)

**Invariant 1 — No subscription drives elements.** The controller never subscribes to the
store. `Player.svelte` has zero `$effect`s touching audio. State enters the controller only
via explicit method calls (`load`, `toggle`, `seek`, `syncUpNext`).

**Invariant 2 — Reflections never command.** Element events (`play`, `pause`, `timeupdate`,
`loadedmetadata`, `error`, `stalled`) flow only DOWN into `StorePort` calls
(`reflectPlaying`, `reportProgress`) and position updates. They never call `load` or
`advance` directly. An expectation set classifies every `pause` event as expected
(controller-initiated, e.g. a `src` change) or external (AirPods disconnect). Only an
unmatched, external pause flips intent exactly once. A dev-mode assertion throws if a
command dispatch is attempted during a reflection.

**Invariant 3 — `ended` is the only event that may start an action.** It funnels through
exactly one method: `advance(reason)` -> `port.peekAdvance` (circuit breaker inside) ->
`applyResult`. No other event may initiate a load or seek.

These invariants are enforced by machine: `scripts/check-player-invariants.sh` (run as a CI
step) fails the build if `.play(`, `.pause(`, or `.src =` appear anywhere in `src/` outside
`controller.ts` / `fakes.ts`, if `RUNAWAY_MAX` appears more than once, or if `Player.svelte`
contains an `<audio` tag or `navigator.mediaSession`.

### Slot state machine

The controller holds two `Slot` objects (`{ el, trackId, crossfadeEligible }`) named
`active` and `standby`. Event listeners are bound once per element at construction, tagged
with the element reference, so a handler checks "am I the active slot's element?" by identity
comparison rather than trusting any mutable boolean.

| Mode | Description |
|---|---|
| `idle` | No track loaded. Both slots empty. |
| `single` | One track playing or paused on the active slot. Standby may be armed with the preloaded next track. |
| `fading` | Crossfade in progress. Former standby is now active (swap already committed). Former active is ramping down. Advance is already committed to the store. |

`resetStandby()` is the **only** code that clears the standby slot. This structurally fixes
the preload-leak class: a standby element whose `src` is set by `syncUpNext` is always
cleaned up through exactly one path.

### Fade-start-commit semantics

When the crossfade window opens (elapsed > duration - crossfadeSec) and the standby slot is
armed, the controller commits the advance **immediately at the fade start**:

1. Swaps slots (standby becomes active).
2. Calls `port.peekAdvance('completed')` to move the store's queue pointer.
3. Updates store, UI, and Media Session to the new track.
4. Starts the incoming element playing at volume 0, ramping up.

The outgoing element's volume ramp-down is purely audible cleanup and is abandonable at any
time (user action, rAF freeze, `ended` event, `destroy`) by calling `abandonFade()`, which
silences and parks the outgoing element without double-advancing. This kills the
fade-end reconcile race class entirely: by the time the outgoing element ends, the advance is
already done and `onEnded` ignores the late event.

### `onPosition` callback

`ControllerDeps.onPosition` is an optional `(pos: PositionUpdate) => void` injected at
construction. The controller calls it on every `timeupdate` and on position-relevant state
changes (load, seek, swap). `Player.svelte` wires this to update its reactive position
display without subscribing to any store or effect; it is the only position-update path.

### Rule for future work

New playback behavior goes in the controller behind the `StorePort` interface. Element access
anywhere else in `src/` is a build failure (CI-enforced). If a feature requires new element
ops, add a method to `PlaybackController`, call it from the command handler, and write a
controller test against `FakeAudio` before the PR.

---

## Known limitations

These are accepted deviations from the full spec, not bugs.

1. **Global scans only.** Navidrome 0.58 has no per-library scan API. The companion triggers
   incremental global scans after uploads. Effect is identical; scope is slightly broader.

2. **MP3-only tag writing.** When an uploaded file lacks title/artist tags, the companion can
   write them only for MP3 (via node-id3). FLAC, M4A, and OGG files without tags are rejected
   with a message asking the user to tag them locally.

3. **Browse-wide de-duplication (no longer a limitation).** As of 0.2.0 every browse
   surface — pool, library, `album/[id]`, and search — collapses duplicate songs/albums
   (the same track in different sources or audio qualities) to a single row, keeping the
   highest-quality copy, via `src/lib/dedupe.ts` (`songKey`/`albumKey`/`dedupeSongs`/
   `dedupeAlbums`). Per-user streaming quality still applies to whatever plays. A user's own
   personal library is intentionally not deduped.

4. **Station pool is always the full accessible set.** Navidrome 0.58's `getRandomSongs`
   cannot filter by library. The "include shared" station flag is not yet functional.

---

## SQLite schema (summary)

| Table | Purpose |
|---|---|
| `users` | Accounts: argon2 hash, role, quota, Navidrome pairing, library path, per-user settings (suggestions, crossfade, stream quality, per-direction swipe actions, TOTP, and `share_library_auto` — continuous library auto-share). |
| `sessions` | Session tokens (hashed), device label, expiry, `lifetime_days` (remember-me + rolling renewal), revocable per device. |
| `playback_state` | One row per user: current track + position + queue snapshot + device, latest write wins — backs cross-device "Continue listening". |
| `playback_diagnostics` | Anomaly-only client telemetry: event (`stall`/`play_rejected`/`breaker`/`fetch_fail`), `visibility` (locked/backgrounded), source, track, position, queue index — surfaced in the admin dashboard. |
| `invites` | Single-use invite tokens (hashed), expiry, used-by, revoked flag. |
| `audit_log` | Append-only: actor, action, detail, timestamp. |
| `stations` | Per-user stations: name, exploration temperature, active flag. |
| `station_feedback` | Append-only: station, track ref, action (like/dislike/skip/completed/served), MBID, artist/title/album/genre/year, timestamp. Source of truth for training. |
| `file_provenance` | Append-only: file path, track identity, action, actor, source path, size, timestamp. |
| `feedback` | User feedback: submitting user, message, page URL, optional screenshot path, timestamp. Gated on `FEEDBACK_ENABLED=true`. |
| `artwork_fetch` | Cover-fetch bookkeeping (one row per album key): which external source was tried, status (`ok`/`notfound`), and when — so the admin cover-fetch job never re-queries the same album. |

Track references store Navidrome track ID plus MusicBrainz ID when available, with
artist+title+album as a tag-fallback identity so feedback survives rescans and file moves.
`station_scores` is a derived cache that is fully rebuildable from `station_feedback`.

**Agent/automation access:** The `feedback` table and the screenshot files in `FEEDBACK_DIR` (defaults to `<DATABASE_PATH parent>/feedback/`) are intentionally accessible to server-side agents and automation. Scripts can query the table and read screenshot files directly to triage, respond, or route feedback without going through the HTTP API.

---

## On-disk music layout

```
/music/               (mounted from MUSIC_PATH on the host)
  shared/             — shared pool; all users granted access
  users/
    alice/            — Alice's personal library; only Alice granted access
    bob/
```
