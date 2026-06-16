# Phase 6: Player Polish — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal (owner feedback 2026-06-11):** shuffle + repeat (one/all), now-playing indicator on track lists, a queue view, playback surviving refresh, an Options page (settings out of the cramped account menu), menu contrast fix, a more engaging Library tab, and an admin 2FA reset.

**Context for every implementer:** same as Phase 5's plan (docs/design/plans/2026-06-11-phase5-ux.md header) — glass theme, Icon.svelte (extend the path map; no emojis), hydration-safe, all gates green before commit (`npm test`, `npm run check`, `npm run build`, `npm run test:e2e`). store.ts and Player.svelte are intricate (voteCache, metaCache, advancing, prefilling+epoch, degraded, crossfade dual-element) — read fully before touching; every existing test stays green.

---

### Task 1: Repeat + shuffle in the player store

**Files:** `src/lib/player/store.ts` + `store.test.ts`, `src/lib/player/queue.ts` (+test, only if a helper fits better there)

- `PlayerState` gains `repeat: 'off' | 'all' | 'one'` and `shuffle: boolean`; store methods `setRepeat(mode)` (and a `cycleRepeat()` off→all→one→off for the UI) and `toggleShuffle()`.
- **Semantics (queue mode — stations are endless and ignore both):**
  - `repeat 'one'`: natural track end (`trackEnded`) replays the current track (seek-to-0 + keep playing — implement as `emit()` with a new `replayNonce` the Player watches, or expose a `player.replay()`; choose the simplest that the Player can act on). Manual next/prev ignore 'one'.
  - `repeat 'all'`: advancing past the last queue track wraps to index 0 (both natural end and manual next).
  - `shuffle: true`: `toggleShuffle` ON shuffles the REMAINING upcoming tracks in place (current stays put; Fisher-Yates over index+1..end); OFF is a no-op order-wise (Spotify-like: un-shuffle restoration is NOT required — document). `playQueue` while shuffle is on shuffles the new queue's upcoming portion immediately.
  - Station mode: setRepeat/toggleShuffle still record state but advance logic ignores them (stations have their own selection); the UI disables the buttons in station mode.
- TDD: repeat-one replays on trackEnded but not on next(); repeat-all wraps (natural + manual); shuffle keeps current track and permutes the rest (seeded? Math.random fine — assert set equality + current position); station mode ignores both; state survives in snapshots.

Commit: `feat: repeat and shuffle modes in the player store`

---

### Task 2: Playback persistence across refresh

**Files:** `src/lib/player/store.ts` + `store.test.ts`, `src/lib/player/Player.svelte` (restore-seek only)

- Persist to `localStorage('playerState.v1')` (guard `typeof localStorage !== 'undefined'`): `{tracks, index, station, repeat, shuffle, elapsedSec, savedAt}` — write debounced (≥2s between writes) on every `emit()`, plus an immediate write on `pagehide`/`visibilitychange:hidden` (Player wires the event, store exposes `persistNow(elapsedSec)`; Player calls it with current `elapsed`).
- `restore()` called once at store module init (browser only): if saved state < 7 days old and has a current track → rebuild queue/index/station/modes, `playing = false` (autoplay is gesture-gated — restore PAUSED), and expose `restoredElapsedSec` in the state. Player: when it first loads a restored track, set `audio.currentTime = restoredElapsedSec` after `loadedmetadata`, once. Voting state: leave voteCache empty (votes remain in the DB; the UI simply starts unlit — acceptable, note it).
- `_resetForTests` clears storage too (use an injectable storage object defaulting to localStorage so tests pass a stub).
- TDD with a stub storage: emit→persist (debounce honored via injectable clock or vi timers), restore rebuilds paused state, stale (>7d) ignored, corrupt JSON ignored.

Commit: `feat: playback state survives reloads (restores paused)`

---

### Task 3: Player UI — shuffle/repeat controls + queue panel

**Files:** `src/lib/player/Player.svelte`, `src/lib/components/Icon.svelte` (icons: `shuffle`, `repeat`, `repeat-one`, `queue` — clean 24x24 monochrome paths)

- **Sheet transport row** gains shuffle (left) and repeat (right) icon buttons Spotify-style: shuffle lit `--accent` when on; repeat cycles off→all→one with `repeat` icon (dim/accent) and `repeat-one` icon for 'one'. Disabled (dim, no-op, `aria-disabled`) in station mode. Mini bar stays uncluttered (no new buttons there).
- **Queue panel:** a `queue` icon button in the sheet header row opens a slide-up panel (same overlay pattern as lyrics — they're siblings; opening one closes the other): "Playing next" list of `tracks.slice(index+1)` (thumbnail, title, artist), each row tap = jump to it (`player.jumpTo(absoluteIndex)` — add to store: sets index directly, playing=true, cancels fade via the existing user-action path), row `trash`/`x` remove (`player.removeAt(absoluteIndex)` — add to store; guard: only upcoming tracks removable). Station mode: panel shows the prefetched upcoming tracks too (same list — they're in the queue) with a dim note "picked by the station". No drag-reorder in v1 (note as future).
- Store additions (`jumpTo`, `removeAt`) TDD'd in store.test.ts.

Commit: `feat: shuffle, repeat, and queue panel in the player`

---

### Task 4: Now-playing indicator + list-header controls

**Files:** `src/lib/components/NowPlayingMark.svelte` (new, tiny), `"src/routes/(app)/album/[id]/+page.svelte"`, `"src/routes/(app)/playlist/[id]/+page.svelte"`, `"src/routes/(app)/search/+page.svelte"`, station detail vote lists optional (skip)

- `NowPlayingMark.svelte`: given a track id, subscribes to the player store; when `current?.id === id` renders a small accent equalizer glyph (three static bars — pure CSS, subtle pulse animation ≤1s, `prefers-reduced-motion` honored) replacing the row's play button slot; row title gets `color: var(--accent)`.
- Album + playlist track rows use it; the row whose track is playing shows the mark instead of ▸ (tapping it pauses/resumes via `player.setPlaying`).
- **Header controls** on album + playlist pages next to Play: a Shuffle button (`player.playQueue(tracks, 0)` then ensure shuffle on — store: `playQueueShuffled(tracks)` helper to avoid a double-emit; add with a one-line test) — repeat stays a player-level control (no header repeat; matches Spotify).

Commit: `feat: now-playing indicators and shuffle-play on lists`

---

### Task 5: Options page + account menu slim-down + menu contrast

**Files:** `"src/routes/(app)/account/options/+page.server.ts"` + `+page.svelte` (new), `"src/routes/(app)/+layout.svelte"`, `src/app.css`

- **/account/options** (auth-gated load returning current settings): glass card listing every user setting with immediate-save controls (PATCH /api/account, toast on save): Playlist suggestions (toggle), Crossfade (select Off/3/6/9/12s, with the platform hint). Settings already persist server-side. Structure it so future settings drop in as rows (label + control + dim description each).
- **Account menus** (desktop dropdown + mobile sheet) slim to: username header, **Options** (→ /account/options), Two-factor authentication, Admin (admins), Send feedback (when enabled), Sign out. Remove the inline suggestion/crossfade controls.
- **Contrast fix:** menus/dropdowns/sheets get a dedicated `.glass-solid` class in app.css — same border/radius but `background: rgba(18, 20, 28, 0.92)` + `backdrop-filter: blur(24px)` so bright album art behind can't wash out text; apply to account dropdown, mobile sheet, SongActions menu, station-detail menu, toast chips. Keep `.glass` for page panels.

Commit: `feat: options page, slimmer account menu, readable overlays`

---

### Task 6: Library tab redesign

**Files:** `"src/routes/(app)/library/+page.server.ts"` (new — light data), `"src/routes/(app)/library/+page.svelte"`

Spotify-inspired but in our glass language:
- **Category cards** (Albums, Artists, Playlists, Genres, Stations, Upload): large rounded cards in a 2-col grid (3-col ≥900px), each with a subtle per-category tinted gradient over the glass (define 6 muted accent hues as CSS vars — stay tasteful/dark, no neon), icon enlarged, label bold. Tap targets ≥96px tall.
- **Quick-resume rows** above the cards (each `{#if}`-gated, horizontal scroll like home): "Your stations" pills (reuse the home pattern) and "Recent playlists" (first 6 from getPlaylists; play button + link). Server load via Promise.allSettled (one failure ≠ blank page; render what resolved).
- Keep the page fast: only the two light fetches.

Commit: `feat: engaging library hub with quick-resume rows`

---

### Task 7: Admin 2FA reset

**Files:** `src/routes/api/admin/users/[id]/+server.ts`, `"src/routes/(app)/admin/+page.svelte"`, `docs/troubleshooting.md`

- PATCH gains `{reset_2fa: true}`: clears `totp_secret_enc`/`totp_enabled`, purges the user's sessions (forces re-login), audits `user.2fa-reset`. Self-reset blocked by the existing self-modify guard (admins use their code via the normal disable flow).
- Admin users table: a "Reset 2FA" button (confirm()) shown only for users with 2FA enabled — include `totp_enabled` in the users GET.
- troubleshooting.md: update the lockout entry — admin-panel reset is now the primary path; CLI remains the break-glass for the admin's own account.

Commit: `feat: admin 2FA reset`

---

### Task 8: Close-out

- Gates + emoji sweep + compose config + docker build.
- e2e additions (no ND needed): /account/options renders both settings for the seeded admin; account menu contains Options and not the old inline toggles.
- README: Phase 6 row; feature bullets touch-up (queue view, repeat/shuffle, options page, persistence).
- `docs/design/notes/phase6-acceptance.md`: manual checklist (repeat-one loops a song; repeat-all wraps an album; shuffle keeps current + permutes rest; now-playing mark follows playback and pauses on tap; queue panel jump/remove; refresh restores paused at position incl. station mode + crossfade off-path; options page saves persist across sessions/devices; menus readable over bright art; library quick-resume rows; admin 2FA reset forces re-login).

Commit: `docs: phase 6 status and acceptance checklist`

---

## Self-review (during writing)

- Owner items mapped: in-album now-playing indicator (T4), shuffle/repeat incl. repeat-one/all with Spotify reference (T1/T3/T4), library spruce-up (T6), queue view (T3), preload question (already shipped Phase 5 — answered, no task), account-menu contrast (T5), Options page with persistent settings (T5 — settings were already server-persisted), refresh-cancels-playback (T2, restores paused due to autoplay policy — documented), 2FA reset fast-follow from the Phase 5 review (T7).
- Sequencing: T1 → T2 → T3 serialize on store/Player; T4 (pages+new component), T5 (options/layout/css), T6 (library), T7 (admin) are mutually disjoint and parallel-safe alongside the store chain except T5/T3 both adding icons — Icon.svelte ownership: T3 owns it (T5 needs no new icons; T6 reuses existing).
- store.ts is at high complexity; T1/T2/T3 each demand full-file reads and full suite green — flagged in every task.
- No placeholders; contracts dictated where subtle (persistence shape, shuffle semantics, jumpTo/removeAt guards, glass-solid).
