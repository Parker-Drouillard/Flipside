# Player Postmortem: The Patch Accumulation That Broke Production

Engineering record for future maintainers. Written 2026-06-12 after the single-writer
rearchitecture landed. No blame — the decisions were reasonable at the time; the problem
was structural.

---

## Accretion timeline

The player started as a straightforward Svelte 5 `$effect` that loaded a track into one
`<audio>` element. Each phase added capability without revisiting the control architecture:

**Phase 5 (UX polish):**
- Preloading: a second `<audio>` element and a `preloadedTrackId` variable were added.
  Hard-cut was extended to a swap-on-`ended` path. The variable was never cleared on hard-cut
  (preload leak planted).
- Restore position: `restoredElapsedSec`/`restoredTrackId` in the store, applied on
  `loadedmetadata` in the component. The guard checked `restoredTrackId` but a user skip
  before metadata arrived left `pendingRestoreSec` live (restore-cascade bug planted).
- Crossfade: a `requestAnimationFrame` ramp with `completeFade()` calling `player.trackEnded()`.
  `completeFade` set `currentId` AFTER calling `trackEnded`, so the main `$effect` reloaded
  the already-playing stream (reload bug).
- Vote feedback: `postFeedback` awaited inside `advance()`, causing skips to block on the
  network before updating the UI.

**Phase 6 (player polish):**
- `replayNonce`: a counter incremented on `repeat-one` completion to trigger a `$effect`
  that sought to 0 and re-played. Added because the main effect was already too complex to
  route replay through it cleanly. Now there were three things that could independently drive
  element ops: the imperative pipeline, the main `$effect`, and the `replayNonce` effect.
- MediaSession handlers registered inside `updateMediaSession()`, which was called from the
  main `$effect`. Handlers could therefore fire before the element was in a consistent state
  on a backgrounded page (lock-screen desync planted in the registration path).

**Phase 7 (mini-features, shared browsing):**
- Lock-screen desync surfaced in production: pausing on the widget stopped audio but the
  widget showed stale metadata on the next natural advance.
- Rapid pause/unpause oscillation surfaced: skipping a track then quickly toggling
  play/pause before the element events settled caused the element to flip between play and
  pause several times.

These bugs were fixed with patches (`a8da9e3`, `b9bbd0b`, `1cae4a3`, `5b5e1c5`) but the
root enabler — three competing control layers — was not addressed until the rearchitecture.

---

## Live bugs: root causes and regression guards

### Rapid pause/unpause oscillation (C1)

**Symptom.** After skipping a track, rapidly toggling play/pause within the element-event
delivery window caused the element to oscillate: play -> pause -> play -> pause several
times, occasionally landing in the wrong state.

**Root cause.** The main `$effect` and the MediaSession `play`/`pause` handlers both
observed `$player.playing` and called `el.play()` / `el.pause()` independently. When a
skip changed `currentId`, the effect re-ran and issued a `play()`. Meanwhile, a `pause`
event from the element (caused by the `src` change) triggered `setPlaying(false)`, which
re-ran the effect, which issued another `play()`. Multiple in-flight intents, no
coordination.

**Fix.** Single-writer controller. The expectation set classifies every `pause` event as
expected (registered before the `src` change) or external. Expected pauses do not flip
intent. The element-event handlers are DOWN-only: they call `reflectPlaying` but never
`load` or `advance`.

**Test.** C1 in `controller.test.ts`: pause->play before events deliver -> exactly one
element pause+play, zero spurious commands after pure event sequences.

---

### Lock-screen widget desync + dead resume (C3, C8)

**Symptom.** After a natural track advance while the phone was locked, the lock-screen
widget showed the previous track's title. Pressing pause on the widget stopped audio but the
resume button had no effect.

**Root cause (metadata).** `updateMediaSession` was called from the main `$effect`. The
`$effect` ran after the element `ended` event triggered `player.trackEnded()` -> store
mutation -> reactive flush. On a backgrounded iOS page, the reactive flush could be delayed
by tens to hundreds of milliseconds. The MediaSession metadata was updated after the delay,
so the widget displayed stale data for the visible interval between the natural end and the
flush.

**Root cause (dead resume).** The `pause` handler called `player.setPlaying(false)`, which
set `playing = false` in the store. On resume, the lock-screen `play` handler called the
MediaSession `play` action, which the first patch (`a8da9e3`) wired to `player.setPlaying(true)`
-> effect flush -> `el.play()`. On a backgrounded page this async chain could fail silently
if iOS had suspended the rAF scheduler.

**Fix.** The controller's `registerMediaHandlers()` is called once at construction.
Handlers call `playIntent()` / `pauseIntent()` directly — synchronous element ops with no
effect-flush step in the path. `refreshMediaSession()` (metadata + `playbackState` assert)
is called inside `load`, `pauseIntent`, and `startFadeCommit`, all synchronously before any
`await`. Advances commit MediaSession to the new track at fade-START (not fade-end) via
`startFadeCommit`.

**Test.** C8 in `controller.test.ts`: Media Session handlers exercise element ops synchronously
pre-await; `playbackState` is asserted on every transition including pause. C3: `pause`
and `emptied` events after a `src` change do not flip intent.

---

### Restore-seek cascade ("flips through songs and pauses") (C7)

**Symptom.** Killing and reopening the app sometimes caused the player to rapidly advance
through several tracks and stop, rather than restoring paused at the saved position.

**Root cause.** `pendingRestoreSec` was stored in the component without a track-id guard.
If the user had skipped to a different track between the restore dispatch and the
`loadedmetadata` event, the stale position was applied to the wrong track. If that track was
shorter than the stored position, `currentTime` was clamped to `duration`, the track
immediately ended, and the circuit breaker (added in `b9bbd0b`) eventually halted playback
after `RUNAWAY_MAX` cascades.

**Fix.** `pendingRestore` in the controller is `{ sec, expectId }`. In `onLoadedMetadata`,
if `active.trackId !== pr.expectId`, the restore is discarded via `consumeRestore()` without
seeking. Additionally, the target is clamped to `duration - 2` to prevent instant-ended
even on the correct track.

**Test.** C5 in `controller.test.ts`: wrong-track discard, clamp to `duration - 2`,
consume-once, duplicate `loadedmetadata`. C7: restore->short-track cascade -> circuit breaker
halts, no bogus feedback.

---

### Fade stall while locked (C4b)

**Symptom.** When the phone was locked during a crossfade window, the fade ramp stalled
(iOS suspends `requestAnimationFrame` for backgrounded pages). The outgoing track kept
playing at full volume; the incoming track stayed at volume 0 and never faded in. The
player did not advance.

**Root cause.** The fade ramp was entirely rAF-driven. If iOS suspended rAF, the ramp
simply stopped. The `ended` event from the outgoing track was then suppressed by the
`fading` flag, so no advance happened.

**Fix.** Fade-start-commit semantics: the advance is committed at the moment the fade
window opens, not at fade-end. The incoming track is immediately set as active and starts
playing (at volume 0, ramping up). If rAF is suspended, the incoming track still plays at
volume 0 — audibly silent but running. When the outgoing track fires `ended`, the controller
is already in `fading` mode with the advance committed, so `abandonFade()` silences and
parks the outgoing element; the incoming track is snapped to volume 1. The track has
already advanced.

**Test.** C4b in `controller.test.ts`: frozen ticker (FakeTicker never delivers frames) +
natural `ended` on the outgoing element -> advance still completes; incoming track playing
at full volume.

---

### Preload slot leak (C11)

**Symptom.** After `removeAt` or `jumpTo` on the queue panel removed the armed next track,
the standby element kept streaming the removed track's audio in the background. Network
traffic continued; the removed track could interfere with the next crossfade.

**Root cause.** `preloadedTrackId` was set when the standby element was armed but was only
cleared in `completeFade` and `cancelFade`. `removeAt` and `jumpTo` dispatched store
mutations that changed the next track, but the component code had no hook to clear the
standby element. Hard-cut advances also failed to clear `preloadedTrackId`.

**Fix.** `resetStandby()` in the controller is the only code that clears the standby slot.
It is called from `cutToTrack` (hard-cut path), `syncUpNext` (before re-arming), and
`abandonFade`. The `upNext` command is dispatched by the store on every intent method that
changes the queue, so the standby slot is always in sync.

**Test.** C11 in `controller.test.ts`: preload ownership across `removeAt` / `jumpTo` /
fade-arm sequences.

---

### 10s skip latency (ongoing investigation)

**Symptom.** On some iOS devices, manually skipping a track takes 8-12 seconds for the new
track to start playing, even when the next track is preloaded.

**Status.** Not yet root-caused. The imperative advance pipeline (`1cae4a3`) made skips
instant in the common case (buffer swap via `cutToTrack`). The long-tail cases may involve
iOS gesture-priming requirements for `play()` after a backgrounded page resumes, or
MSE/fetch constraints on the stream endpoint. A timing script has been provided to the
owner. This is tracked separately and is out of scope for the rearchitecture.

---

## Why the three-layer design failed

The root enabler was that all playback logic lived in a Svelte component with no unit tests.
The 89 store tests validated queue semantics, vote logic, and state transitions but could not
observe element behavior. Each new feature was implemented as a patch to the component's
effect(s) and handlers, with acceptance verified manually on device.

This worked until the number of interacting async paths (effects, MediaSession handlers,
element events, `advance()`) exceeded what could be manually held in mind. At that point,
fixes to one path regressed another. The patch cycle accelerated: each fix was narrow enough
to pass the manual test but left the underlying interaction intact for the next incident.

The rearchitecture closes this gap by extracting all playback logic into a plain TypeScript
class (`PlaybackController`) that is fully node-testable via injected fakes. Future features
must land in the controller with tests, or they fail review.

---

## Superseded plan: imperative advance pipeline

`docs/design/plans/2026-06-12-imperative-advance-pipeline.md` documented the
intermediate step between the pure-patch era and the rearchitecture: adding `peekAdvance`
to the store, writing `advanceToTrack` / `imperativeAdvance` in `Player.svelte`, and
demoting the main `$effect` to a reconciler. That work landed in commits `6dcc5b0` and
`1cae4a3`. The plan is deleted because it describes an intermediate state that no longer
exists: the rearchitecture (`ff93f30`) replaced `Player.svelte`'s imperative pipeline with
the controller entirely. The test coverage it specified (peekAdvance TDD, dislike-skip path,
MediaSession handlers) is carried forward in `controller.test.ts` as C1, C7, C8.

---

## Rules going forward

1. New playback behavior goes in `controller.ts`. Element access anywhere else in `src/` is
   a CI build failure.
2. Every new behavior that touches element ops or advance semantics gets at least one
   controller test written before the implementation.
3. The iPhone acceptance script (`docs/design/notes/player-acceptance.md`) is the
   release gate for any player change. Items 1-5 are revert-immediate on failure; items
   6-11 are fix-forward.
4. The circuit breaker (`RUNAWAY_MAX`) exists exactly once. The invariant check enforces
   this. Do not duplicate it.
