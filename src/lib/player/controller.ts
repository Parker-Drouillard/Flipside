/**
 * PlaybackController — the SINGLE WRITER of the two audio elements and the
 * Media Session. Plain TypeScript: no Svelte, no `Audio`/`navigator` at module
 * scope (everything is constructor-injected), so it is fully node-testable.
 *
 * The three invariants from the rearchitecture plan are realized here:
 *  1. No subscription drives elements — the controller never subscribes to the
 *     store. State flows in via explicit method calls (load/toggle/seek/…) and
 *     out via the StorePort (reflectPlaying/reportProgress/…).
 *  2. Reflections never command — element events only ever call StorePort
 *     methods or update local position; they never call load/advance directly
 *     except through the ONE pipeline below.
 *  3. `ended` is the only element event that may start an action, funneled
 *     through exactly one method: `advance(reason)`.
 *
 * Slots, not booleans: `active`/`standby` are slot objects `{ el, trackId }`.
 * Event listeners are bound ONCE per element at construction and tagged with the
 * element reference, so an event handler can ask "am I the active slot's
 * element?" rather than trusting a mutable boolean. `resetStandby()` is the only
 * code that clears the standby slot (fixes the preload-leak class structurally).
 *
 * Fade = commit-at-start: when the fade window opens with standby armed, the
 * controller immediately swaps slots, asks `peekAdvance('completed')`, and
 * updates store/UI/Media Session to the NEW track. The outgoing element's
 * ramp-down is purely audible cleanup and is abandonable at any time.
 */

import type { Track } from './queue';
import type { AdvanceResult } from './store';
import type { StorePort, PlayerCommand } from './commands';
import { resolveDuration } from './format';

// ── Injected element abstraction ────────────────────────────────────────────

/**
 * The minimal element surface the controller needs. Both `HTMLAudioElement`
 * (via a thin adapter in Player.svelte) and `FakeAudio` satisfy this. Property
 * writes go through setters so a fake can log them.
 */
export interface ElementHandle {
  src: string;
  volume: number;
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly readyState: number;
  setSrc(value: string): void;
  setVolume(value: number): void;
  setCurrentTime(value: number): void;
  play(): Promise<void>;
  pause(): void;
  addEventListener(name: string, fn: (ev?: unknown) => void): void;
  removeEventListener(name: string, fn: (ev?: unknown) => void): void;
}

export interface TickerLike {
  request(cb: (now: number) => void): number;
  cancel(id: number): void;
}

/**
 * A `setTimeout`/`clearTimeout`-style timer used by the stall-recovery watchdog.
 * Distinct from `TickerLike` (rAF, which the browser FREEZES on a hidden tab —
 * useless for recovering a stall that happens precisely while backgrounded). A
 * timer keeps firing (throttled) in the background, so it can drive recovery.
 */
export interface TimerLike {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface MediaSessionLike {
  playbackState: 'none' | 'paused' | 'playing';
  setPlaybackState(state: 'none' | 'paused' | 'playing'): void;
  setMetadata(meta: {
    title?: string;
    artist?: string;
    album?: string;
    artwork?: { src: string; sizes?: string }[];
  }): void;
  setActionHandler(
    action: 'play' | 'pause' | 'nexttrack' | 'previoustrack' | 'seekto',
    handler: ((details?: { seekTime?: number }) => void) | null
  ): void;
  /**
   * Push the position/duration/playbackRate to the OS so the lock-screen
   * scrubber tracks playback (iOS Now Playing). `undefined` clears it. iOS
   * throws on NaN/Infinity or position outside [0, duration]; callers must
   * pass already-sane values (the controller clamps + guards before calling).
   */
  setPositionState(state?: { duration: number; playbackRate: number; position: number }): void;
}

/** Position state shape sent to the OS (already clamped + finite). */
export interface MediaPositionState {
  duration: number;
  playbackRate: number;
  position: number;
}

export interface ControllerDeps {
  /** The two audio elements. Index 0 starts as active, index 1 as standby. */
  elements: [ElementHandle, ElementHandle];
  ticker: TickerLike;
  /**
   * Timer for the stall-recovery watchdog (setTimeout/clearTimeout). Optional:
   * when absent, recovery still happens on resume (visibility / play intent) but
   * there is no autonomous watchdog while the page stays backgrounded.
   */
  timer?: TimerLike;
  /** Monotonic clock in ms (Date.now / performance.now). */
  now: () => number;
  mediaSession: MediaSessionLike | null;
  /** Build a stream URL from a track id. */
  streamUrl: (trackId: string) => string;
  port: StorePort;
  /** Optional UI position callback (see design note in PR report). */
  onPosition?: (pos: PositionUpdate) => void;
  /** Crossfade duration in seconds; 0 disables crossfade (hard-cut only). */
  crossfadeSec?: number;
  /** Hook invoked by the Media-Session `previoustrack` handler (store wires prev()). */
  onPrevious?: () => void;
  /**
   * Optional anomaly hook: the controller calls this when playback misbehaves
   * (active-element stall/error, or a rejected play()). The host enriches it
   * with store context (source/queue index) and beacons it. Kept optional so the
   * controller stays pure and node-testable.
   */
  onDiagnostic?: (event: 'stall' | 'play_rejected' | 'stall_recovered', detail?: { trackId?: string | null; positionSec?: number; detail?: string }) => void;
}

/** Shape pushed to the UI on every position-relevant element event. */
export interface PositionUpdate {
  elapsed: number;
  duration: number;
  trackId: string | null;
}

// ── Slot machine ──────────────────────────────────────────────────────────────

interface Slot {
  el: ElementHandle;
  trackId: string | null;
  /** Whether the armed standby track may be crossfaded into (vs hard-cut). */
  crossfadeEligible?: boolean;
}

type Mode = 'idle' | 'single' | 'fading';

// ── Restore-seek guard ─────────────────────────────────────────────────────

interface PendingRestore {
  sec: number;
  expectId: string;
}

export class PlaybackController {
  private active: Slot;
  private standby: Slot;
  private mode: Mode = 'idle';

  private readonly ticker: TickerLike;
  private readonly timer: TimerLike | null;
  private readonly now: () => number;
  private readonly ms: MediaSessionLike | null;
  private readonly streamUrl: (trackId: string) => string;
  private readonly port: StorePort;
  private readonly onPosition?: (pos: PositionUpdate) => void;
  private crossfadeSec: number;
  private readonly onPrevious?: () => void;
  private readonly onDiagnostic?: (event: 'stall' | 'play_rejected' | 'stall_recovered', detail?: { trackId?: string | null; positionSec?: number; detail?: string }) => void;

  /** Optimistic play/pause intent (mirrors store intent; reflections converge it). */
  private intentPlaying = false;

  /** Pending one-shot restore-seek (cleared after apply or discard). */
  private pendingRestore: PendingRestore | null = null;

  /** Current track metadata for Media Session re-asserts (pause / visibility). */
  private currentMeta: Track | null = null;

  /** Fade ramp bookkeeping. */
  private fadeRafId: number | null = null;
  private fadeStartMs: number | null = null;
  private fadeDurationMs = 0;
  private fadeOutEl: ElementHandle | null = null;

  /**
   * The outgoing element parked-with-src during a swap's continuity window. It
   * holds a live src ONLY until the incoming (now-active) element confirms it is
   * live (first `playing`/`timeupdate`), at which point it is fully silenced
   * (paused + src='') so it can never become an orphan that plays over the active
   * track. Null when no element is parked. (See the phantom-playback fix.)
   */
  private parkedEl: ElementHandle | null = null;

  /**
   * Expectation set: element events the controller itself caused and therefore
   * must NOT classify as external. Each entry is a short-lived token keyed by
   * (element, kind). A `pause` event matching an expectation is "expected" and
   * does not flip intent; an unmatched pause is "external" (AirPods) and flips
   * intent to paused exactly once.
   */
  private expectations = new Set<string>();

  /** Has the current track crossed the sustained-play threshold yet? */
  private reportedProgress = false;

  /** Wall-clock ms of the last throttled timeupdate positionState push (0 = never). */
  private lastPositionPushMs = 0;
  /**
   * Minimum gap between timeupdate-driven positionState pushes (~1s) so the
   * lock-screen scrubber tracks near-live while playing. Discrete transitions
   * (play/pause/seek/load/fade-commit) bypass this and push immediately.
   */
  private static readonly POSITION_THROTTLE_MS = 1000;

  /** Re-entrancy guard for the async advance/fetch path (store façade guard is off-path). */
  private advancing = false;

  /**
   * Stall-recovery state. `stalled` is set when the active element's media fetch
   * is starved (`stalled`/`error`) while we still intend to play — a transient,
   * recoverable condition on mobile (backgrounded tab network suspension), NOT a
   * reason to stop. It is cleared the moment playback makes progress again
   * (timeupdate). `recoverAttempts` bounds how many reload-and-replay cycles we
   * try before giving up; `watchdogHandle` is the pending recovery timer.
   */
  private stalled = false;
  private recoverAttempts = 0;
  private watchdogHandle: unknown = null;
  /** Delay before the watchdog attempts a recovery reload (browser may self-resume first). */
  private static readonly STALL_RECOVERY_DELAY_MS = 6000;
  /** Max reload-and-replay cycles before giving up and converging to paused. */
  private static readonly MAX_STALL_RECOVERIES = 3;

  private destroyed = false;

  constructor(deps: ControllerDeps) {
    this.ticker = deps.ticker;
    this.timer = deps.timer ?? null;
    this.now = deps.now;
    this.ms = deps.mediaSession;
    this.streamUrl = deps.streamUrl;
    this.port = deps.port;
    this.onPosition = deps.onPosition;
    this.crossfadeSec = deps.crossfadeSec ?? 0;
    this.onPrevious = deps.onPrevious;
    this.onDiagnostic = deps.onDiagnostic;

    this.active = { el: deps.elements[0], trackId: null };
    this.standby = { el: deps.elements[1], trackId: null };

    // Bind element listeners ONCE, tagged with the element reference. The handler
    // resolves its own role at call time by comparing against the live active
    // slot — never trusting a mutable boolean (slot-machine discipline).
    this.bindElement(deps.elements[0]);
    this.bindElement(deps.elements[1]);

    // Register Media Session handlers ONCE (never re-registered on track change).
    this.registerMediaHandlers();
  }

  // ── Public API ───────────────────────────────────────────────────────────

  /**
   * Load a track into the active element and (optionally) start playback.
   * Synchronous element ops happen before any await so Media Session stays in
   * lockstep on a backgrounded page.
   */
  load(track: Track, opts: { autoplay: boolean; resumeAtSec?: number; expectId?: string } = { autoplay: false }): void {
    if (this.destroyed) return;
    // Any in-flight fade is abandoned by a fresh load (user/queue action).
    this.abandonFade();
    // A fresh load is an authoritative restart — there is a new active track, so
    // any element still parked-with-src from a prior swap must be silenced now
    // (don't wait for the new element's first timeupdate). Guarantees the
    // single-live-src invariant across a user/queue load.
    this.silenceParked();

    this.intentPlaying = opts.autoplay;
    this.currentMeta = track;
    this.reportedProgress = false;
    // A fresh load supersedes any in-flight stall recovery.
    this.stalled = false;
    this.recoverAttempts = 0;
    this.clearWatchdog();

    // Arm restore-seek guard if a resume target was provided.
    if (typeof opts.resumeAtSec === 'number' && opts.resumeAtSec > 0) {
      this.pendingRestore = { sec: opts.resumeAtSec, expectId: opts.expectId ?? track.id };
    } else if (this.pendingRestore && this.pendingRestore.expectId === track.id) {
      // A fresh load without a resume target for the same track id supersedes a
      // stale pending restore (e.g. user reloaded then immediately re-played) —
      // clear it so it doesn't seek the freshly-loaded track.
      this.pendingRestore = null;
    }

    this.active.trackId = track.id;
    const el = this.active.el;
    el.setVolume(1);
    // Changing src on a PLAYING element surfaces a pause/emptied event we caused
    // — expect it. But registering the expectation unconditionally on an already
    // -paused element leaves a stale token (no pause fires) that would later eat
    // a genuine external (AirPods) pause. Only expect when the element is playing.
    if (!el.paused) this.expect(el, 'pause');
    el.setSrc(this.streamUrl(track.id));

    this.refreshMediaSession();

    if (opts.autoplay) {
      this.startPlay(el);
      this.assertPlaybackState('playing');
    } else {
      this.assertPlaybackState('paused');
    }

    this.emitPosition(0, resolveDuration(undefined, track.durationSec));
  }

  /**
   * Update the crossfade duration at runtime (user changed the setting). 0
   * disables crossfade (hard-cut only). Does not disturb an in-flight fade.
   */
  setCrossfadeSec(sec: number): void {
    this.crossfadeSec = Math.max(0, sec || 0);
  }

  /** Toggle play/pause based on current intent. */
  toggle(): void {
    if (this.intentPlaying) this.pauseIntent();
    else this.playIntent();
  }

  /** User/Media-Session play intent. */
  playIntent(): void {
    if (this.destroyed) return;
    this.abandonFade();
    this.intentPlaying = true;
    if (this.stalled) {
      // Resuming after a stall: reload the (starved) resource rather than calling
      // play() on it directly — a bare play() on a stalled element rejects with
      // AbortError ("interrupted by a new load"). A user-initiated resume gets a
      // fresh recovery budget.
      this.recoverAttempts = 0;
      this.recoverActive();
    } else {
      this.startPlay(this.active.el);
    }
    // Authoritative controller-initiated resume: reflect the new state to the
    // store immediately. (reflectPlaying mutates+emits only — NOT a command, so
    // this does not violate reflections-never-command.) The element's own `play`
    // event will also reflect(true) later, which is idempotent.
    this.port.reflectPlaying(true);
    this.assertPlaybackState('playing');
    // Immediate, unthrottled position push so the lock-screen scrubber un-freezes
    // (playbackRate 1) at the correct spot instantly rather than waiting for the
    // next throttled timeupdate. emitPosition resets lastPositionPushMs so the
    // following throttled push is correctly spaced.
    this.emitPosition(this.elapsed, this.duration);
  }

  /** User/Media-Session pause intent (controller-initiated ⇒ expected pause). */
  pauseIntent(): void {
    if (this.destroyed) return;
    this.abandonFade();
    // A deliberate pause cancels any pending stall recovery (the user wants it
    // stopped, not reloaded).
    this.stalled = false;
    this.recoverAttempts = 0;
    this.clearWatchdog();
    this.intentPlaying = false;
    this.expect(this.active.el, 'pause');
    this.active.el.pause();
    // Authoritative controller-initiated pause: the resulting `pause` event is
    // consumed as expected and never reflects, so the controller must reflect
    // the new state itself or the play/pause icon stays stuck.
    this.port.reflectPlaying(false);
    this.assertPlaybackState('paused');
    // Immediate, unthrottled position push so the lock-screen scrubber freezes
    // (playbackRate 0) at the exact current position instantly rather than at the
    // last throttled tick. emitPosition resets lastPositionPushMs too.
    this.emitPosition(this.elapsed, this.duration);
    // Re-assert metadata on pause so iOS keeps the lock-screen widget alive.
    this.refreshMediaSession();
  }

  /** Seek the active element. Cancels any fade (user action). */
  seek(sec: number): void {
    if (this.destroyed) return;
    this.abandonFade();
    this.active.el.setCurrentTime(sec);
    this.emitPosition(sec, resolveDuration(this.active.el.duration, this.currentMeta?.durationSec));
  }

  /**
   * The ONE event-initiated action. `ended` funnels here, as do Media Session
   * next/previous and dislike-skip (reason 'skip'). Asks the port for policy,
   * then applies the result to the elements.
   */
  async advance(reason: 'skip' | 'completed'): Promise<void> {
    if (this.destroyed) return;
    // Re-entrancy guard: the store façade guard (`advancing`) is off the runtime
    // path (the controller calls peekAdvance/fetchNext directly), so guard the
    // async fetch path here to prevent overlapping advances.
    if (this.advancing) return;
    // A fade has already committed an advance to the NEXT track at fade-start.
    // Whatever the caller now wants (skip to the track *after* that, or a late
    // natural `ended`) must first abandon the in-flight fade so we end up exactly
    // one advance past the committed track — never swallowed, never doubled.
    if (this.mode === 'fading') {
      this.abandonFade();
    }
    this.advancing = true;
    try {
      const result = this.port.peekAdvance(reason);
      await this.applyResult(result);
    } finally {
      this.advancing = false;
    }
  }

  /**
   * Arm (or clear) the standby slot with the announced up-next track. Called by
   * the store via the `upNext` command. `resetStandby()` is invoked first so the
   * standby slot is never silently overwritten while still armed.
   */
  syncUpNext(track: Track | null, crossfadeEligible: boolean): void {
    if (this.destroyed) return;
    if (this.mode === 'fading') return; // never re-arm mid-fade
    // Same-id guard: if standby is already armed with this exact track, leave it
    // alone — re-setting the src would restart the preload buffering (churn).
    if (track && this.standby.trackId === track.id) {
      this.standby.crossfadeEligible = crossfadeEligible;
      return;
    }
    this.resetStandby();
    if (!track) return;
    this.standby.trackId = track.id;
    this.standby.crossfadeEligible = crossfadeEligible;
    // Warm the standby element (preload) regardless of crossfade eligibility.
    this.standby.el.setSrc(this.streamUrl(track.id));
  }

  /** Expose Media Session re-assert for the UI (visibility / pause paths). */
  refreshMediaSession(): void {
    if (!this.ms || !this.currentMeta) return;
    const t = this.currentMeta;
    this.ms.setMetadata({
      title: t.title,
      artist: t.artist,
      album: t.album,
      artwork: [
        { src: `/api/coverart/${t.coverArtId}?size=96`, sizes: '96x96' },
        { src: `/api/coverart/${t.coverArtId}?size=512`, sizes: '512x512' }
      ]
    });
    // Some iOS builds drop the action handlers when the metadata object is
    // replaced (which is why next/back show up grayed-out). Re-register them
    // after every metadata push. Registration is idempotent — setActionHandler
    // overwrites — so this never stacks handlers.
    this.registerMediaHandlers();
    this.assertPlaybackState(this.intentPlaying ? 'playing' : 'paused');
  }

  /** Visibility returned to foreground: re-assert metadata + playbackState. */
  handleVisibilityVisible(): void {
    if (this.destroyed) return;
    // E2: a foreground/visibility re-assert is an authoritative re-anchor of the
    // session on the single ACTIVE element. Close any still-open parked
    // continuity window NOW rather than waiting for the active element's first
    // live-confirm event — on mobile the OS can resume a parked-with-src element
    // WITHOUT delivering a `play` event to the page (so the event-driven onPlay
    // force-pause never runs), leaving two elements audible. Silencing the parked
    // element here makes the orphan window un-resumable; the active element keeps
    // the Now-Playing widget anchored, so continuity is preserved.
    this.silenceParked();
    this.refreshMediaSession();
    // Returning to the foreground is the most reliable moment to recover a stall
    // that the browser suspended while hidden and never resumed.
    if (this.stalled && this.intentPlaying) this.recoverActive();
  }

  /** Flush position to storage (pagehide / visibility hidden). */
  flushPosition(): void {
    this.port.persistNow(this.active.el.currentTime || 0);
  }

  /** Current elapsed/duration getters for the UI. */
  get elapsed(): number {
    return this.finiteElapsed(this.active.el.currentTime);
  }
  get duration(): number {
    return resolveDuration(this.active.el.duration, this.currentMeta?.durationSec);
  }
  get currentTrackId(): string | null {
    return this.active.trackId;
  }

  /** Tear down: stop both elements, detach listeners, cancel fade. */
  destroy(): void {
    this.destroyed = true;
    this.abandonFade();
    this.clearWatchdog();
    // Silence both elements before detaching so nothing keeps playing after
    // teardown (the host then removes them from the DOM).
    for (const slot of [this.active, this.standby]) {
      try {
        slot.el.pause();
        slot.el.setSrc('');
      } catch {
        /* ignore */
      }
    }
    for (const slot of [this.active, this.standby]) {
      const bound = this.boundHandlers.get(slot.el);
      if (bound) {
        for (const [name, fn] of bound) slot.el.removeEventListener(name, fn);
      }
    }
    this.boundHandlers.clear();
  }

  // ── Command sink adapter ───────────────────────────────────────────────────

  /**
   * Translate an incoming store command into controller method calls. This is
   * the function registered via `setCommandSink`.
   */
  readonly handleCommand = (cmd: PlayerCommand): void => {
    switch (cmd.type) {
      case 'load':
        this.load(cmd.track, {
          autoplay: cmd.autoplay,
          resumeAtSec: cmd.resumeAtSec,
          expectId: cmd.expectId
        });
        break;
      case 'setPlaying':
        if (cmd.value) this.playIntent();
        else this.pauseIntent();
        break;
      case 'upNext':
        this.syncUpNext(cmd.track, cmd.crossfadeEligible);
        break;
    }
  };

  // ── Internals ──────────────────────────────────────────────────────────────

  private boundHandlers = new Map<ElementHandle, [string, (ev?: unknown) => void][]>();
  /** Stable per-element id for expectation keys (slot-role independent). */
  private elementIds = new Map<ElementHandle, number>();

  private bindElement(el: ElementHandle): void {
    const handlers: [string, (ev?: unknown) => void][] = [
      ['play', () => this.onPlay(el)],
      ['pause', () => this.onPause(el)],
      ['ended', () => this.onEnded(el)],
      ['timeupdate', () => this.onTimeUpdate(el)],
      ['loadedmetadata', () => this.onLoadedMetadata(el)],
      ['error', () => this.onError(el)],
      ['stalled', () => this.onStall(el)]
    ];
    for (const [name, fn] of handlers) el.addEventListener(name, fn);
    this.boundHandlers.set(el, handlers);
  }

  // — Element event handlers (DOWN-only: StorePort + position, never command) —

  private onPlay(el: ElementHandle): void {
    if (el !== this.active.el) {
      // DEFENSIVE ORPHAN GUARD (phantom-playback fix): a NON-active element just
      // started playing — a parked-with-src outgoing element or an armed standby
      // preload that iOS / a stale media-session binding / a buffering autoplay
      // resumed out of band. Previously this was silently ignored, leaving an
      // element producing sound that the UI never reflected and no control could
      // reach ("can't see it, can't stop it"). Force it back to paused
      // immediately. The pause we cause is expected (and any stale token cleared
      // first) so it never masks a later genuine external pause. We do NOT clear
      // src here: if this is the parked element it is silenced by the active
      // element's confirm-live path; if it is the standby preload, clearing src
      // would drop the warmed buffer.
      this.clearExpectations(el);
      this.expect(el, 'pause');
      el.pause();
      return;
    }
    // The element is now playing: any pending pause expectation on it is stale
    // (a play supersedes a not-yet-delivered pause). Clearing it here prevents a
    // later genuine external pause from being misclassified as expected.
    this.clearExpectations(el);
    this.port.reflectPlaying(true);
    // Reflect-side Media Session re-assert on the authoritative 'playing' event.
    // This is command-free (only MediaSession writes — allowed in the
    // controller) and re-anchors the widget when iOS resumes a backgrounded
    // page: the widget can otherwise show paused-while-playing until the user
    // taps play. Re-assert playbackState + a cheap metadata/handler re-register
    // + a fresh position state so the scrubber un-freezes.
    this.refreshMediaSession();
    this.assertPositionState(
      this.finiteElapsed(el.currentTime),
      resolveDuration(el.duration, this.currentMeta?.durationSec)
    );
    // The incoming element is confirmed live → fully silence any element still
    // parked-with-src from the swap (continuity window is over).
    this.silenceParked();
  }

  private onPause(el: ElementHandle): void {
    if (el !== this.active.el) return; // outgoing/standby element — ignore
    if (el.ended) return; // natural end handled by onEnded, not a pause
    // Classify: expected (controller-initiated) vs external (AirPods etc.).
    if (this.consume(el, 'pause')) {
      // Expected pause — do not flip intent.
      return;
    }
    // External pause — flips intent exactly once.
    this.intentPlaying = false;
    this.port.reflectPlaying(false);
    this.assertPlaybackState('paused');
  }

  private onEnded(el: ElementHandle): void {
    // INVARIANT 3: ended is the only event that may start an action.
    // Element-identity guard first: a late `ended` from the outgoing/standby
    // element after a swap must be ignored. (The fade swapped slots at commit;
    // the outgoing element is no longer this.active.el, so a late outgoing-ended
    // is dropped here — this guard alone prevents the double-advance.)
    if (el !== this.active.el) return;
    if (this.mode === 'fading') {
      // The ACTIVE (incoming) element ended while the ramp is still running —
      // this happens when iOS freezes rAF on a locked phone so the ramp never
      // completes and the new (often short) track reaches its natural end. The
      // identity guard above already killed any late outgoing-ended, so here we
      // abandon the stalled fade and advance, instead of swallowing the end.
      this.abandonFade();
    }
    void this.advance('completed');
  }

  private onTimeUpdate(el: ElementHandle): void {
    if (el !== this.active.el) return;
    // The active element is producing time → it is confirmed live; silence any
    // element still parked-with-src from the swap (continuity window is over).
    this.silenceParked();
    // Progress also means any stall has recovered — clear the recovery state.
    this.noteRecovered();
    const elapsed = this.finiteElapsed(el.currentTime);
    const duration = resolveDuration(el.duration, this.currentMeta?.durationSec);
    // UI gets every tick; the OS position state is throttled (~5s) — pushing it
    // on every timeupdate is needless Media Session churn and can itself stutter
    // the scrubber on iOS.
    this.emitPosition(elapsed, duration, { osState: false });
    const nowMs = this.now();
    if (nowMs - this.lastPositionPushMs >= PlaybackController.POSITION_THROTTLE_MS) {
      this.lastPositionPushMs = nowMs;
      this.assertPositionState(elapsed, duration);
    }

    // Sustained-play → reset circuit breaker once per track.
    if (elapsed > 1 && !this.reportedProgress) {
      this.reportedProgress = true;
      this.port.reportProgress();
    }

    // Crossfade window check (commit-at-start semantics).
    this.maybeStartFade(elapsed, duration);
  }

  private onLoadedMetadata(el: ElementHandle): void {
    if (el !== this.active.el) return;
    // Restore-seek guard: apply once, only when the loading track matches the
    // expected id, clamped to duration-2 to avoid instant-ended cascades.
    const pr = this.pendingRestore;
    if (pr) {
      if (this.active.trackId !== pr.expectId) {
        // Wrong track now loading (user skipped before metadata) — discard.
        this.pendingRestore = null;
        this.port.consumeRestore();
        return;
      }
      const dur = el.duration;
      const target = dur > 0 ? Math.min(pr.sec, Math.max(0, dur - 2)) : pr.sec;
      el.setCurrentTime(target);
      this.pendingRestore = null;
      this.port.consumeRestore();
      this.emitPosition(target, resolveDuration(dur, this.currentMeta?.durationSec));
    }
  }

  /**
   * `stalled` — the UA's media fetch is starved. This is transient and usually
   * recoverable: it is what a mobile browser does to a backgrounded tab's
   * network reads, and the element resumes (fires `playing`/`timeupdate`) when
   * bytes arrive. Treating it as a terminal stop (the old behavior) turned a
   * buffer hiccup into a permanent "playback died while the screen was locked".
   * So: keep the play intent, surface the anomaly, and arm a watchdog to recover
   * if the browser does NOT resume on its own.
   */
  private onStall(el: ElementHandle): void {
    if (el !== this.active.el) return; // stall on standby — ignore (preload)
    this.beginStall('stalled');
  }

  /**
   * `error` — more serious than a stall, but on mobile a backgrounded stream
   * whose fetch the OS tore down also surfaces here. If we still intend to play,
   * attempt recovery immediately (an error will not self-resume); only converge
   * to paused when there is no play intent to honour.
   */
  private onError(el: ElementHandle): void {
    if (el !== this.active.el) return; // error on standby — ignore (preload)
    this.beginStall('error');
  }

  /**
   * Shared entry for stalled/error on the active element. Emits the diagnostic
   * (tagged with the trigger so stalled-vs-error is distinguishable in the data),
   * then either recovers (if we intend to play) or converges to paused.
   */
  private beginStall(trigger: 'stalled' | 'error'): void {
    this.onDiagnostic?.('stall', {
      trackId: this.active.trackId,
      positionSec: this.finiteElapsed(this.active.el.currentTime),
      detail: trigger
    });
    if (!this.intentPlaying) {
      // Nothing to recover — converge to paused (truthful UI).
      this.port.reflectPlaying(false);
      this.assertPlaybackState('paused');
      return;
    }
    this.stalled = true;
    if (trigger === 'error') {
      // An error won't self-resume — reload now.
      this.recoverActive();
    } else {
      // A stall may self-resume — give the browser a window, then recover.
      this.armWatchdog();
    }
  }

  /** Arm (replacing any prior) the watchdog that reloads a still-stalled element. */
  private armWatchdog(): void {
    if (!this.timer) return; // no timer injected — rely on resume-driven recovery
    this.clearWatchdog();
    this.watchdogHandle = this.timer.set(() => {
      this.watchdogHandle = null;
      if (this.stalled && this.intentPlaying && !this.destroyed) this.recoverActive();
    }, PlaybackController.STALL_RECOVERY_DELAY_MS);
  }

  private clearWatchdog(): void {
    if (this.timer && this.watchdogHandle !== null) {
      this.timer.clear(this.watchdogHandle);
      this.watchdogHandle = null;
    }
  }

  /**
   * Recover a stalled active element: reload its resource and seek back to where
   * it stalled, then replay. Reloading (vs a bare play() on a starved element) is
   * also what avoids the AbortError a resume-after-stall otherwise produces.
   * Bounded by MAX_STALL_RECOVERIES; once exhausted, converge to paused so the UI
   * is truthful. No-op when there is nothing to recover.
   */
  private recoverActive(): void {
    if (this.destroyed || !this.stalled || !this.intentPlaying) return;
    const trackId = this.active.trackId;
    if (trackId == null) return;
    if (this.recoverAttempts >= PlaybackController.MAX_STALL_RECOVERIES) {
      // Recovery exhausted — give up and converge to paused.
      this.stalled = false;
      this.recoverAttempts = 0;
      this.clearWatchdog();
      this.intentPlaying = false;
      this.port.reflectPlaying(false);
      this.assertPlaybackState('paused');
      return;
    }
    this.recoverAttempts++;
    this.clearWatchdog();
    const el = this.active.el;
    const pos = this.finiteElapsed(el.currentTime);
    // Seek-back is applied via the restore-seek guard once metadata returns.
    this.pendingRestore = { sec: pos, expectId: trackId };
    if (!el.paused) this.expect(el, 'pause'); // reload surfaces a pause we caused
    el.setSrc(this.streamUrl(trackId));
    this.startPlay(el);
    // Re-arm so a recovery that itself stalls tries again (bounded by the cap).
    this.armWatchdog();
  }

  /**
   * Playback made progress — if we were recovering from a stall, clear the stall
   * state and surface a `stall_recovered` event so the fix's efficacy is
   * measurable. Cheap to call on every timeupdate (guarded by the flag).
   */
  private noteRecovered(): void {
    if (!this.stalled) return;
    this.stalled = false;
    this.recoverAttempts = 0;
    this.clearWatchdog();
    this.onDiagnostic?.('stall_recovered', {
      trackId: this.active.trackId,
      positionSec: this.finiteElapsed(this.active.el.currentTime)
    });
  }

  // — Advance result application —

  private async applyResult(result: AdvanceResult): Promise<void> {
    switch (result.kind) {
      case 'track':
        this.cutToTrack(result.track);
        break;
      case 'replay': {
        const el = this.active.el;
        el.setCurrentTime(0);
        // Repeat-one replays the same (possibly short) track from 0 — reset the
        // sustained-play flag so the breaker treats the replay as a fresh track
        // and a repeat-one of a short track doesn't trip the cascade halt.
        this.reportedProgress = false;
        this.startPlay(el);
        this.assertPlaybackState('playing');
        break;
      }
      case 'fetch': {
        const track = await this.port.fetchNext();
        if (this.destroyed) return;
        if (track) {
          this.cutToTrack(track);
        } else {
          this.intentPlaying = false;
          this.expect(this.active.el, 'pause');
          this.active.el.pause();
          // Authoritative stop: the expected pause won't reflect — reflect here.
          this.port.reflectPlaying(false);
          this.assertPlaybackState('paused');
        }
        break;
      }
      case 'stop':
        this.intentPlaying = false;
        this.expect(this.active.el, 'pause');
        this.active.el.pause();
        // Authoritative stop: the expected pause won't reflect — reflect here.
        this.port.reflectPlaying(false);
        this.assertPlaybackState('paused');
        break;
    }
  }

  /**
   * Hard-cut to a track. If the standby slot is already armed with this exact
   * track and ready, swap slots (gapless); otherwise load into the active
   * element. Either way the new track becomes active synchronously.
   */
  private cutToTrack(track: Track): void {
    this.intentPlaying = true;
    this.currentMeta = track;
    this.reportedProgress = false;

    if (this.standby.trackId === track.id && this.standby.el.readyState >= 2) {
      // Swap path: standby is buffered with this track.
      const outgoing = this.active.el;
      this.swapSlots();
      const el = this.active.el; // now the formerly-standby element
      el.setVolume(1);
      // SESSION CONTINUITY: start the incoming element BEFORE pausing the
      // outgoing one so there is never a moment with zero live elements (iOS
      // tears down Now Playing if the only audio element goes paused, even
      // momentarily). Then park the outgoing element: pause it but DO NOT clear
      // its src — a parked-with-src element keeps the session anchored. Its src
      // is cleared later, only when the next preload arms it (resetStandby in
      // syncUpNext).
      this.startPlay(el);
      this.parkOutgoing(outgoing);
      this.refreshMediaSession();
      this.assertPlaybackState('playing');
      this.emitPosition(this.finiteElapsed(el.currentTime), resolveDuration(el.duration, track.durationSec));
    } else {
      // Hard-cut path: load into active element.
      this.resetStandby();
      this.active.trackId = track.id;
      const el = this.active.el;
      el.setVolume(1);
      this.expect(el, 'pause'); // src change surfaces a pause we caused
      el.setSrc(this.streamUrl(track.id));
      this.startPlay(el);
      this.refreshMediaSession();
      this.assertPlaybackState('playing');
      this.emitPosition(0, resolveDuration(undefined, track.durationSec));
    }
  }

  // — Fade (commit-at-start) —

  private maybeStartFade(elapsed: number, duration: number): void {
    if (this.crossfadeSec <= 0) return;
    if (this.mode === 'fading') return;
    if (!this.intentPlaying) return;
    if (duration <= 0) return;
    // Degenerate-track guard: skip fade for jingles.
    if (duration <= this.crossfadeSec + 3) return;
    if (!this.standby.trackId || !this.standby.crossfadeEligible) return;
    if (this.standby.el.readyState < 1) return;
    // Enter the fade window?
    if (elapsed < duration - this.crossfadeSec || elapsed >= duration) return;

    this.startFadeCommit();
  }

  /**
   * COMMIT-AT-START: the moment the fade window opens we swap slots, ask the
   * port for the advance, and update store/UI/Media Session to the NEW track.
   * The outgoing element's ramp-down is abandonable cleanup.
   */
  private startFadeCommit(): void {
    const outgoing = this.active.el;
    const incoming = this.standby.el;

    // Commit the advance NOW (peekAdvance moves the store's queue pointer).
    const result = this.port.peekAdvance('completed');
    if (result.kind !== 'track') {
      // Standby armed but policy says no straight track (fetch/stop/replay):
      // fall back to the normal pipeline without a fade.
      void this.applyResult(result);
      return;
    }
    const newTrack = result.track;

    // Swap slots: incoming becomes active.
    this.swapSlots();
    this.mode = 'fading';
    this.fadeOutEl = outgoing;
    this.intentPlaying = true;
    this.currentMeta = newTrack;
    this.reportedProgress = false;
    this.active.trackId = newTrack.id;

    incoming.setVolume(0);
    this.startPlay(incoming);

    // Update UI + Media Session to the NEW track immediately.
    this.refreshMediaSession();
    this.assertPlaybackState('playing');
    this.emitPosition(this.finiteElapsed(incoming.currentTime), resolveDuration(incoming.duration, newTrack.durationSec));

    // Begin the audible ramp (purely cosmetic; abandonable).
    this.fadeDurationMs = this.crossfadeSec * 1000;
    this.fadeStartMs = null;
    const step = (nowMs: number) => {
      if (this.mode !== 'fading') return; // abandoned
      if (this.fadeStartMs === null) this.fadeStartMs = nowMs;
      const t = Math.min((nowMs - this.fadeStartMs) / this.fadeDurationMs, 1);
      if (this.fadeOutEl) this.fadeOutEl.setVolume(Math.max(0, 1 - t));
      this.active.el.setVolume(Math.min(1, t));
      if (t < 1) {
        this.fadeRafId = this.ticker.request(step);
      } else {
        this.finishFade();
      }
    };
    this.fadeRafId = this.ticker.request(step);
  }

  /** Natural ramp completion — silence + park the outgoing element. */
  private finishFade(): void {
    if (this.mode !== 'fading') return;
    this.mode = 'single';
    this.fadeRafId = null;
    this.fadeStartMs = null;
    if (this.fadeOutEl) {
      // Park the outgoing element: pause + silence but LEAVE its src intact so a
      // live element keeps the Media Session anchored (continuity). Its src is
      // cleared only when the next preload arms this slot (resetStandby via the
      // requestUpNext below).
      this.parkOutgoing(this.fadeOutEl);
    }
    this.fadeOutEl = null;
    this.active.el.setVolume(1);
    // Standby was dropped mid-fade (syncUpNext no-ops while fading); ask the
    // store to re-announce the up-next. requestUpNext → syncUpNext → resetStandby
    // is what finally clears the parked element's src and re-arms the preload,
    // so crossfade works on the NEXT track too. (resetStandby stays the sole
    // standby clearer; parking merely defers it to the next arm.)
    this.port.requestUpNext();
  }

  /**
   * Abandon an in-progress fade WITHOUT double-advancing: cancel the ramp, snap
   * the (already-active) incoming element to full volume, and park the outgoing
   * element. Safe to call when not fading (no-op). This is the "abandonable
   * cleanup" the plan calls for (user action / rAF freeze / ended).
   */
  private abandonFade(): void {
    if (this.fadeRafId !== null) {
      this.ticker.cancel(this.fadeRafId);
      this.fadeRafId = null;
    }
    if (this.mode !== 'fading') return;
    this.mode = 'single';
    this.fadeStartMs = null;
    if (this.fadeOutEl) {
      // Park the outgoing element with src intact (see finishFade / parkOutgoing
      // for the continuity rationale). resetStandby — via the requestUpNext
      // below — remains the sole clearer of the parked src.
      this.parkOutgoing(this.fadeOutEl);
    }
    this.fadeOutEl = null;
    this.active.el.setVolume(1);
    // Re-announce the up-next dropped while fading so the NEXT crossfade has a
    // target. requestUpNext → syncUpNext → resetStandby clears the parked src
    // and re-arms the preload.
    this.port.requestUpNext();
  }

  private swapSlots(): void {
    const tmp = this.active;
    this.active = this.standby;
    this.standby = tmp;
  }

  /**
   * Park the outgoing (now-standby) element after a swap/fade: silence + pause
   * it but LEAVE ITS src INTACT. Parking-with-src means there is always a live
   * element holding the Media Session (continuity); the parked src is cleared
   * only when the next preload arms this slot (resetStandby, the sole clearer).
   * The pause we cause here is classified as expected — and any stale token is
   * cleared first — so a later external (AirPods) pause on this element is never
   * eaten by a stale expectation.
   */
  private parkOutgoing(out: ElementHandle): void {
    this.clearExpectations(out);
    this.expect(out, 'pause');
    out.setVolume(0);
    out.pause();
    // Remember the parked element so it can be fully silenced (src cleared) the
    // moment the incoming element confirms it is live — see silenceParked. Until
    // then its src is deliberately left intact to anchor the Media Session
    // (continuity), but the window is now BOUNDED (until incoming confirms live)
    // rather than open until the next preload arm. This closes the orphan window
    // that produced phantom lock-screen playback.
    this.parkedEl = out;
  }

  /**
   * Fully silence the element parked-with-src during a swap, once the incoming
   * (active) element has confirmed it is live. Pauses + clears its src so it can
   * never self-resume into uncontrolled, invisible playback. The single live
   * element (the active one, with positionState) keeps the Now-Playing widget
   * anchored, so the continuity goal is preserved. No-op if nothing is parked or
   * if the parked element is somehow the active one (defensive).
   */
  private silenceParked(): void {
    const out = this.parkedEl;
    if (!out) return;
    this.parkedEl = null;
    if (out === this.active.el) return; // never silence the live track
    this.clearExpectations(out);
    this.expect(out, 'pause');
    out.pause();
    out.setSrc('');
    out.setVolume(1);
    // If the parked element is the current standby slot (the usual case after a
    // swap), keep the slot bookkeeping consistent: its trackId is now stale.
    if (out === this.standby.el) {
      this.standby.trackId = null;
      this.standby.crossfadeEligible = false;
    }
  }

  /** The ONLY code that clears the standby slot (preload-leak fix). */
  private resetStandby(): void {
    if (this.standby.trackId !== null || this.standby.el.src) {
      this.standby.trackId = null;
      this.standby.crossfadeEligible = false;
      this.standby.el.setSrc('');
      this.standby.el.setVolume(1);
    }
    // If the standby element was the still-parked outgoing element, it has now
    // been silenced by this reset — drop the pending park reference.
    if (this.parkedEl === this.standby.el) this.parkedEl = null;
  }

  // — Media Session —

  private registerMediaHandlers(): void {
    if (!this.ms) return;
    // Synchronous element op pre-await on every handler (lock-screen correctness).
    this.ms.setActionHandler('play', () => {
      this.playIntent();
    });
    this.ms.setActionHandler('pause', () => {
      this.pauseIntent();
    });
    this.ms.setActionHandler('nexttrack', () => {
      void this.advance('skip');
    });
    this.ms.setActionHandler('previoustrack', () => {
      // Previous is queue-only and decided by the store (it moves the queue
      // pointer and re-issues a `load` command). The controller's only job here
      // is to abandon any in-flight fade synchronously; the onPrevious hook lets
      // the host wire the store's prev() call.
      this.abandonFade();
      this.onPrevious?.();
    });
    this.ms.setActionHandler('seekto', (details) => {
      if (details && typeof details.seekTime === 'number') {
        this.seek(details.seekTime);
      }
    });
  }

  /** Assert playbackState on EVERY transition (incl. pause). */
  private assertPlaybackState(state: 'playing' | 'paused'): void {
    if (!this.ms) return;
    this.ms.setPlaybackState(state);
  }

  /**
   * Push position/duration to the OS so the lock-screen scrubber stays live.
   * iOS THROWS on NaN/Infinity or position outside [0, duration] (it tears down
   * the whole Now Playing session), so guard every field: a non-finite or
   * non-positive duration means "position unknown" → emit a cleared state
   * (undefined) rather than a bogus one. position is clamped to [0, duration].
   * playbackRate is 1 while playing, 0 while paused (iOS shows a frozen
   * scrubber for rate 0, which is what we want when paused).
   */
  private assertPositionState(elapsed: number, duration: number): void {
    if (!this.ms) return;
    const dur = Number(duration);
    if (!Number.isFinite(dur) || dur <= 0) {
      // Duration not yet known (pre-loadedmetadata / live stream) — clear it.
      this.ms.setPositionState(undefined);
      return;
    }
    let pos = Number(elapsed);
    if (!Number.isFinite(pos)) pos = 0;
    pos = Math.min(Math.max(pos, 0), dur);
    const rate = this.intentPlaying ? 1 : 0;
    this.ms.setPositionState({ duration: dur, playbackRate: rate, position: pos });
  }

  // — play() with rejection handling (iOS NotAllowedError) —

  private startPlay(el: ElementHandle): void {
    el.play().catch((err: unknown) => {
      // A rejected play() on an auto-advance is a prime suspect for "playback
      // stops after a couple of tracks while locked" — capture it with the
      // rejection name so we can confirm the cause from real sessions.
      if (el === this.active.el) {
        const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : 'PlayError';
        this.onDiagnostic?.('play_rejected', {
          trackId: this.active.trackId,
          positionSec: this.finiteElapsed(el.currentTime),
          detail: name
        });
        // If this play() was a stall-recovery attempt, do NOT converge to paused:
        // the watchdog (bounded by MAX_STALL_RECOVERIES) will retry. Otherwise it
        // is a genuine refused play (e.g. autoplay without a gesture) — stop.
        if (this.stalled && this.intentPlaying) return;
      }
      // play() rejected (e.g. iOS NotAllowedError outside a gesture). Converge to
      // paused; do not retry (≤1 attempt).
      this.intentPlaying = false;
      this.port.reflectPlaying(false);
      this.assertPlaybackState('paused');
    });
  }

  // — Expectation set (expected-vs-external pause classification) —

  private expect(el: ElementHandle, kind: string): void {
    this.expectations.add(this.expectKey(el, kind));
  }

  /** Drop every pending expectation for an element (clears stale tokens). */
  private clearExpectations(el: ElementHandle): void {
    const prefix = `${this.expectId(el)}:`;
    for (const key of [...this.expectations]) {
      if (key.startsWith(prefix)) this.expectations.delete(key);
    }
  }

  /** Stable per-element id (assigned once); shared by expectKey/clearExpectations. */
  private expectId(el: ElementHandle): number {
    let id = this.elementIds.get(el);
    if (id === undefined) {
      id = this.elementIds.size;
      this.elementIds.set(el, id);
    }
    return id;
  }

  private consume(el: ElementHandle, kind: string): boolean {
    const key = this.expectKey(el, kind);
    if (this.expectations.has(key)) {
      this.expectations.delete(key);
      return true;
    }
    return false;
  }

  private expectKey(el: ElementHandle, kind: string): string {
    // Stable per-element id (assigned once at construction). Independent of slot
    // role so a swap mid-flight cannot invalidate an outstanding expectation.
    return `${this.expectId(el)}:${kind}`;
  }

  /** Coerce a raw element currentTime to a finite, non-negative number (E1). */
  private finiteElapsed(elapsed: number): number {
    return Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0;
  }

  /**
   * Push a position update to the UI AND (by default) to the OS Now Playing
   * position state. The discrete callers (load/seek/swap/fade-commit/restore)
   * want an immediate, unthrottled OS push so the lock-screen scrubber snaps to
   * the new spot. The high-frequency `timeupdate` path passes `osState: false`
   * and drives its own throttled push (see onTimeUpdate) so we don't hammer the
   * Media Session on every tick.
   */
  private emitPosition(elapsed: number, duration: number, opts: { osState?: boolean } = {}): void {
    // FINAL GUARD: never let a non-finite value reach the UI or the OS. Callers
    // already prefer resolveDuration, but a misbehaving element (live stream
    // reporting Infinity, NaN before loadedmetadata) can still pass a bad number
    // through the high-frequency timeupdate path — sanitize here too (E1).
    const e = this.finiteElapsed(elapsed);
    const d = Number.isFinite(duration) && duration > 0 ? duration : 0;
    this.onPosition?.({ elapsed: e, duration: d, trackId: this.active.trackId });
    if (opts.osState !== false) {
      this.assertPositionState(e, d);
      // A discrete push also (re)starts the throttle clock so a timeupdate that
      // lands microseconds later doesn't immediately push again.
      this.lastPositionPushMs = this.now();
    }
  }
}

// ── Real-DOM adapters (browser-only; called at mount, never at module scope) ──
//
// These live HERE — alongside the controller, the ONE place allowed to touch a
// real `<audio>` element and the Media Session — so the rest of `src/` (notably
// Player.svelte) never references `.play()`/`.pause()`/`.src`/`navigator.media-
// Session`. The player-invariants check enforces exactly that boundary.

/** Adapt a real `HTMLAudioElement` to the controller's `ElementHandle`. */
export function createAudioHandle(el: HTMLAudioElement): ElementHandle {
  return {
    get src() { return el.src; },
    set src(v: string) { el.src = v; },
    get volume() { return el.volume; },
    set volume(v: number) { el.volume = v; },
    get currentTime() { return el.currentTime; },
    set currentTime(v: number) { el.currentTime = v; },
    get duration() { return el.duration; },
    get paused() { return el.paused; },
    get ended() { return el.ended; },
    get readyState() { return el.readyState; },
    setSrc(v: string) {
      if (v) {
        el.src = v;
      } else {
        el.removeAttribute('src');
      }
      el.load();
    },
    setVolume(v: number) { el.volume = v; },
    setCurrentTime(v: number) { el.currentTime = v; },
    play() { return el.play(); },
    pause() { el.pause(); },
    addEventListener(name, fn) { el.addEventListener(name, fn as EventListener); },
    removeEventListener(name, fn) { el.removeEventListener(name, fn as EventListener); }
  };
}

/** A `requestAnimationFrame`-backed ticker for the crossfade ramp. */
export function createRafTicker(): TickerLike {
  return {
    request: (cb) => requestAnimationFrame(cb),
    cancel: (id) => cancelAnimationFrame(id)
  };
}

/**
 * Null-safe adapter over `navigator.mediaSession`. Returns null when the API is
 * absent (SSR, or browsers without Media Session) so the controller degrades to
 * no lock-screen integration without any branching at call sites.
 */
export function createBrowserMediaSession(): MediaSessionLike | null {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return null;
  const ms = navigator.mediaSession;
  return {
    get playbackState() { return ms.playbackState; },
    set playbackState(s) { ms.playbackState = s; },
    setPlaybackState(s) { ms.playbackState = s; },
    setMetadata(meta) { ms.metadata = new MediaMetadata(meta); },
    setActionHandler(action, handler) {
      ms.setActionHandler(action, handler as MediaSessionActionHandler | null);
    },
    setPositionState(state) {
      // Older Safari builds lack setPositionState entirely, and some throw a
      // TypeError on unsupported fields — degrade silently in both cases. The
      // controller has already clamped/guarded, but keep the try/catch as the
      // last line of defence (iOS throws on invalid state and would otherwise
      // tear down the whole Now Playing session).
      if (typeof ms.setPositionState !== 'function') return;
      try {
        ms.setPositionState(state);
      } catch {
        /* unsupported field / invalid state — ignore */
      }
    }
  };
}
