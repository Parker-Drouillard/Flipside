# Player Rearchitecture: Single-Writer PlaybackController

## Context

The player has accreted ~10 features patch-by-patch (votes, prefill, crossfade, persistence, circuit breaker, imperative advance pipeline), leaving **three competing control layers** that can all drive the two audio elements: the imperative pipeline (`advanceToTrack`/`peekAdvance`), a reactive "reconciler" `$effect`, and raw element event handlers calling `player.setPlaying`. A read-only audit confirmed five candidate feedback loops (live bug: rapid pause/unpause oscillation after skips), leaky element-role bookkeeping (hard-cut never clears `preloadedTrackId`; restore never sets `currentId`), duplicated circuit-breaker logic, and a fade that stalls if iOS freezes rAF while locked. The owner asked for a root-cause review instead of more patches. Outcome: one writer, one data flow direction, the loop *class* made impossible.

## Target architecture

```
consumers (9 pages, NowPlayingMark, SongActions)      Player.svelte (presentation only)
        │ store intent methods                              │ gestures → controller methods
        ▼                                                   ▼
┌──────────────── store.ts ─────────────────┐   ┌── PlaybackController (controller.ts) ──┐
│ pure queue/session/vote/persist state     │   │ OWNS both audio elements + MediaSession│
│ intent methods: mutate + emit + dispatch  │──▶│ load/play/pause/seek/fade/swap/preload │
│   ONE command (sync) to controller        │cmd│ slot state machine (active/standby)    │
│ peekAdvance/fetchNext = advance policy +  │◀──│ asks port.peekAdvance on 'ended'/fade  │
│   circuit breaker (called BY controller)  │port│ restore-seek guard lives here          │
│ _reflectPlaying(p): mutate+emit only —    │◀──│                                         │
│   structurally cannot dispatch commands   │   └────────────────────────────────────────┘
└───────────────────────────────────────────┘              │ element events (DOWN only)
                                                            ▼
                                                   <audio> A   <audio> B
```

**Three invariants (make the loop class impossible):**
1. No subscription drives elements — controller never subscribes to the store; Player.svelte has zero `$effect`s touching audio.
2. Reflections never command — element events flow only DOWN into `_reflectPlaying`/position updates; dev-mode assertion throws if a dispatch happens during reflection. External pauses (AirPods) are classified expected-vs-external (only external flips intent).
3. `ended` is the only element event that may start an action, funneled through exactly one pipeline: `controller.advance(reason)` → `port.peekAdvance` (circuit breaker inside) → apply result.

**Slots, not booleans:** `active`/`standby` slot objects `{el, trackId}` swapped by reference; events tagged with their slot at attach time; `resetStandby()` is the only code that clears standby (fixes the preload leak structurally).

**Fade semantics — commit at fade START (owner decision 2026-06-12):** when the fade window opens and standby is armed, the controller immediately: swaps slots, asks `peekAdvance('completed')`, updates store/UI/Media Session to the NEW track, starts it at volume ramping up — the outgoing element's ramp-down is purely audible cleanup, abandonable at any time (user action, rAF freeze, ended) by silencing it. This kills the fade-end reconcile race class entirely and matches Spotify ("the screen switches the moment the new track fades in"). `ended`-while-fading and frozen-rAF cases become trivial.

**Lock-screen constraint preserved:** Media Session handlers live IN the controller and act on elements + `peekAdvance` synchronously (no Svelte effects in the path) — advances keep working while iOS has the page backgrounded.

`PlayerState.playing` = optimistic intent set by intent methods, converged by controller reflections (authoritative). In node tests with no controller attached, the store behaves standalone — existing tests stay green by construction.

## Files

| File | Status |
|---|---|
| `src/lib/player/commands.ts` | new (~60 lines): `PlayerCommand` union (`load`/`setPlaying`/`upNext`), `StorePort` interface, `setCommandSink`/`dispatchCommand` (no-op without sink) |
| `src/lib/player/controller.ts` | new (~450 lines): `PlaybackController` with injected `{elements, ticker, now, mediaSession, streamUrl, port}` — fully node-testable |
| `src/lib/player/fakes.ts` | new (test-only): `FakeAudio` (deferred play() promise, scriptable async events, ordered op log), `FakeTicker`, `FakeMediaSession` |
| `src/lib/player/controller.test.ts` | new (~600 lines): transitions + regression suite C1–C11 (below) |
| `src/lib/player/store.ts` | modified: + one `dispatchCommand` per intent method, + `_reflectPlaying`; later `advance()`/`trackEnded()`/`next()` become thin wrappers over `peekAdvance`+`fetchNext` (deletes the duplicate circuit breaker — `RUNAWAY_MAX` greps once afterwards) |
| `src/lib/player/Player.svelte` | rewritten (~480 lines, keeps markup/styles): no `<audio>` tags, no reconciler/crossfade/preload effects, no MediaSession code; onMount builds controller (elements appended to document.body), registers sink, issues boot `load` (paused, with restore payload), renders from store + controller position events |
| `src/lib/player/store.test.ts` | ~72 of 89 tests transfer (mechanical edits at most); ~17 that encode dead internals (`peekAdvance` protocol tests, `restoredTrackId` handshake, advancing-guard internals) are deleted and re-encoded as controller tests |
| `queue.ts`, all 11 consumer files | untouched (verify: `git diff --stat` shows nothing outside `src/lib/player/` + tests + docs) |

Public contract preserved exactly: 19 store methods, 10 `PlayerState` fields, `toTrack`/`persistNow` exports; `NowPlayingMark.svelte`'s `setPlaying` toggle keeps controlling audio via the command channel.

## Key controller tests (written FIRST, against fakes)

- C1 oscillation detector: pause→play before events deliver → exactly one element pause+play, zero commands after pure event sequences (the live bug as a regression test)
- C2 play() rejection (iOS NotAllowedError) → paused state, ≤1 attempt
- C3 pause/emptied events after src change → intent stays playing, `playing` never flickers
- C4 ended during fade → exactly one advance; late ended from inactive slot ignored; **C4b frozen ticker + natural ended → advance still completes** (pre-existing stall bug — must be fixed, not inherited)
- C5 restore-seek: wrong-track discard, clamp to duration−2, consume-once, duplicate loadedmetadata
- C6 error/stalled on active vs standby
- C7 restore→short-track cascade → circuit breaker halts, no bogus feedback
- C8 Media Session handlers: element op synchronous pre-await; playbackState asserted incl. on pause
- C9 external pause (AirPods) classified once; expected pauses ignored
- C10 dislike-skip end-to-end; C11 preload ownership across removeAt/jumpTo/fade-arm

## Migration (staged big-bang: strangle at the API seam, atomic at the element seam)

Coexistence of controller + reconciler would be a *third* superposition of the loop bug — the element ownership change must be one atomic commit.

1. **PR-0 (zero runtime risk):** commit `fakes.ts`, `commands.ts` (types+sink), `controller.ts`, `controller.test.ts` (C1–C11 + ported behavior tests). Imported by nothing at runtime. Tag deployed commit `pre-controller`.
2. **PR-1 (atomic cutover):** store gains command dispatches + `_reflectPlaying` and becomes the façade; Player.svelte rewritten presentational; `peekAdvance`-as-UI-protocol, reconciler, `advanceToTrack`, `handlePlay/Pause/Ended`, crossfade rAF, and MediaSession code all deleted IN THE SAME COMMIT; 17 dead tests deleted with rationale; store dedupe of `advance()`.
   Review assertions: grep `\.play\(|\.pause\(|\.src` in Player.svelte → nothing; `RUNAWAY_MAX` once; `playerState.v1` schema byte-compatible (rollback safety); feedback POST/DELETE shapes unchanged; SSR-safe (no Audio/navigator at module scope; build + `/` render pass).
3. Deploy when the owner can run the acceptance script within minutes; rollback = `git revert <PR-1>` (or reset to `pre-controller`) + rebuild — purely frontend, no schema/server changes.

## Verification

- Gates: full unit suite (ported + controller), `npm run check`, build, e2e (11) green at both PRs; new e2e: rapid-skip spam then pause/unpause stability.
- **Owner iPhone acceptance (risk-ordered):** (1) rapid pause/unpause ×6 — no oscillation; (2) lock-screen natural advance — widget updates with the music; (3) lock-screen pause→wait 10s→resume→next→prev; (4) kill+reopen → restored paused at position, following track starts at 0:00, no machine-gun advances; (5) crossfade: screen/widget flip at fade-IN start (new semantic), pause/skip mid-fade clean, **locked-phone fade window still advances**; (6) station votes incl. un-vote and back-nav; (7) hammer next ×5 queue + station — instant when prefetched, breaker doesn't trip on manual skips; (8) AirPods remove/reinsert/stem controls; (9) queue panel jump/remove incl. the armed next track; (10) repeat-one/all, shuffle; (11) NowPlayingMark row toggle.
- Failure on items 1–5 → revert immediately; 6–11 → fix-forward.

## Regression prevention & documentation (permanent, not one-off)

1. **Every live bug from this incident becomes a named regression test.** The controller suite encodes them explicitly so they cannot silently return: `C1-oscillation (rapid pause/unpause)`, `C3/C8-lock-screen-desync`, `C4b-fade-stall-while-locked`, `C7-restore-seek-cascade`, `C11-preload-slot-leak`, plus the Phase-5/6 fixes already in store tests (vote leak, prefill epoch, restore-not-published). CI runs all of it on every push (workflow already exists).
2. **Invariants enforced by machine, not memory:**
   - Dev-mode assertion in the store: dispatching a command during a reflection throws — the loop class fails loudly in development instead of oscillating in production.
   - New `scripts/check-player-invariants.sh`, run as a CI step: fails the build if `\.play\(|\.pause\(|\.src\s*=` appears anywhere in `src/` outside `controller.ts`/`fakes.ts`, if `RUNAWAY_MAX` appears more than once, or if `Player.svelte` contains `<audio` or `navigator.mediaSession`. Structural drift gets caught at PR time forever.
3. **The testability gap that caused this is closed permanently.** The root enabler of the patch cycle was that all playback logic lived in an untestable Svelte component (zero component tests; 89 store tests couldn't see element behavior). After extraction, the entire playback state machine is plain TS under unit test — future features land in the controller *with* tests or fail review.
4. **Documentation:**
   - `docs/architecture.md` gains a "Playback engine" section: the data-flow diagram, the three invariants, the slot state machine table, fade-start-commit semantics, and the rule for future work ("new playback behavior goes in the controller behind the StorePort; element access anywhere else is a build failure").
   - New `docs/notes/player-postmortem.md`: honest incident record — the accretion timeline, each live bug (oscillation, lock-screen desync, restore cascade, fade stall, 10s skips) with root cause and the test that now guards it, and why the layered design failed. Written for future maintainers (or future agents) so the same architecture mistake isn't reintroduced.
   - `CONTRIBUTING.md` gains a short "Touching the player" checklist (invariants, required tests, the manual iPhone script as release gate).
5. **Living acceptance script:** the risk-ordered iPhone checklist is committed as `docs/design/notes/player-acceptance.md` and referenced from CONTRIBUTING — it's the standing release gate for any future player change, not a one-time artifact.

## Out of scope (unchanged)

Server/API, station engine, votes endpoints, persistence schema, all consumer pages, queue.ts semantics. The 10s skip-latency investigation continues separately after stability lands (timing script already provided to the owner; instant-swap eligibility on iOS may need gesture-priming, a follow-up).
