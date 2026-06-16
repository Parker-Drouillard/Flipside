/**
 * Test fakes for the PlaybackController. Plain TypeScript — no Svelte, no real
 * `Audio`/`navigator`, no DOM. Drives the controller deterministically under
 * vitest in node.
 *
 * Design notes:
 * - `FakeAudio.play()` returns a DEFERRED promise: the test decides when (and
 *   whether) it resolves or rejects, mirroring the iOS NotAllowedError path and
 *   normal async play start.
 * - Element events are SCRIPTED and DELIVERED ON FLUSH: emitting an event queues
 *   it; `FakeAudio.flush()` delivers all queued events synchronously. This models
 *   the browser's "events arrive in a later task" behavior and lets tests assert
 *   that pure event sequences (with nothing flushed) produce zero element ops.
 * - A single op log is SHARED across all FakeAudio instances (passed in at
 *   construction). Each entry is `{op, arg, seq}` with a monotonic global seq so
 *   ordering across both elements is observable. Volume writes are additionally
 *   recorded per-instance in `volumeHistory`.
 */

// ── Op log ──────────────────────────────────────────────────────────────────

export interface OpLogEntry {
  /** Which element produced the op (label assigned at construction). */
  el: string;
  op: string;
  arg?: unknown;
  /** Global monotonic sequence across all sharing instances. */
  seq: number;
}

export class OpLog {
  entries: OpLogEntry[] = [];
  private _seq = 0;
  record(el: string, op: string, arg?: unknown): void {
    this.entries.push({ el, op, arg, seq: this._seq++ });
  }
  /** All ops for a given op name (across all elements), in order. */
  ofOp(op: string): OpLogEntry[] {
    return this.entries.filter((e) => e.op === op);
  }
  /** All ops produced by a given element label, in order. */
  ofEl(el: string): OpLogEntry[] {
    return this.entries.filter((e) => e.el === el);
  }
  count(op: string): number {
    return this.entries.filter((e) => e.op === op).length;
  }
  clear(): void {
    this.entries = [];
  }
}

// ── FakeAudio ─────────────────────────────────────────────────────────────────

type AudioEventName =
  | 'play'
  | 'pause'
  | 'ended'
  | 'timeupdate'
  | 'loadedmetadata'
  | 'error'
  | 'stalled';

interface DeferredPlay {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err?: unknown) => void;
  settled: boolean;
}

/**
 * A scriptable stand-in for HTMLAudioElement covering exactly the surface the
 * controller touches: src, volume, currentTime, duration, paused, ended,
 * readyState, play(), pause(), addEventListener/removeEventListener.
 */
export class FakeAudio {
  readonly label: string;
  private log: OpLog;

  // Element state.
  src = '';
  volume = 1;
  currentTime = 0;
  duration = 0;
  paused = true;
  ended = false;
  readyState = 0; // 0 = HAVE_NOTHING; tests bump to >= 2 to allow swap

  /** Per-instance record of every volume assignment (ramp inspection). */
  volumeHistory: number[] = [];

  // Listeners registered by the controller, keyed by event name.
  private listeners = new Map<AudioEventName, Set<(ev?: unknown) => void>>();
  // Events emitted but not yet delivered.
  private pending: { name: AudioEventName; ev?: unknown }[] = [];

  // The current outstanding play() deferral (if any).
  private deferred: DeferredPlay | null = null;

  constructor(label: string, log: OpLog) {
    this.label = label;
    this.log = log;
  }

  // — Property-like setters that the controller drives via assignment —
  // We expose explicit setter methods so the controller's `el.src = x` style
  // is mirrored through a thin wrapper (see ElementHandle in controller).

  setSrc(value: string): void {
    this.src = value;
    this.log.record(this.label, 'src', value);
    // Setting a (new) src returns the element to a not-loaded state.
    this.readyState = value ? 1 : 0;
    this.ended = false;
  }

  setVolume(value: number): void {
    this.volume = value;
    this.volumeHistory.push(value);
    this.log.record(this.label, 'volume', value);
  }

  setCurrentTime(value: number): void {
    this.currentTime = value;
    this.log.record(this.label, 'currentTime', value);
  }

  play(): Promise<void> {
    this.log.record(this.label, 'play');
    this.paused = false;
    this.ended = false;
    const d: DeferredPlay = {
      settled: false
    } as DeferredPlay;
    d.promise = new Promise<void>((resolve, reject) => {
      d.resolve = () => {
        if (d.settled) return;
        d.settled = true;
        resolve();
      };
      d.reject = (err?: unknown) => {
        if (d.settled) return;
        d.settled = true;
        reject(err);
      };
    });
    this.deferred = d;
    return d.promise;
  }

  pause(): void {
    this.log.record(this.label, 'pause');
    this.paused = true;
  }

  // — Listener registration —

  addEventListener(name: AudioEventName, fn: (ev?: unknown) => void): void {
    let set = this.listeners.get(name);
    if (!set) {
      set = new Set();
      this.listeners.set(name, set);
    }
    set.add(fn);
  }

  removeEventListener(name: AudioEventName, fn: (ev?: unknown) => void): void {
    this.listeners.get(name)?.delete(fn);
  }

  // — Test scripting —

  /** Resolve the outstanding play() promise (simulates successful start). */
  resolvePlay(): void {
    this.deferred?.resolve();
  }

  /** Reject the outstanding play() promise (e.g. iOS NotAllowedError). */
  rejectPlay(err: unknown = new Error('NotAllowedError')): void {
    this.deferred?.reject(err);
  }

  /** Queue an event for delivery on the next flush(). */
  emit(name: AudioEventName, ev?: unknown): void {
    this.pending.push({ name, ev });
  }

  /** Mark the element ready enough for a swap (readyState >= 2). */
  ready(): void {
    this.readyState = 2;
  }

  /**
   * Deliver all queued events synchronously, in emission order. Returns the
   * number of events delivered. Listeners added during delivery do not receive
   * the current batch.
   */
  flush(): number {
    const batch = this.pending;
    this.pending = [];
    for (const { name, ev } of batch) {
      const set = this.listeners.get(name);
      if (!set) continue;
      for (const fn of [...set]) fn(ev);
    }
    return batch.length;
  }

  /** Convenience: simulate a natural end (sets flags, queues 'ended'). */
  endNaturally(): void {
    this.ended = true;
    this.paused = true;
    this.emit('ended');
  }
}

// ── FakeTicker ────────────────────────────────────────────────────────────────

/**
 * Manual replacement for requestAnimationFrame. The controller schedules a
 * callback via `request(cb)`; the test advances time by calling `step(nowMs)`,
 * which invokes the most-recently-scheduled callback with the given timestamp.
 * `cancel()` clears a pending callback (frozen-rAF / abandoned-ramp cases).
 */
export class FakeTicker {
  private cb: ((now: number) => void) | null = null;
  private _id = 0;
  /** Number of frames actually delivered (for assertions). */
  framesDelivered = 0;

  request(cb: (now: number) => void): number {
    this.cb = cb;
    return ++this._id;
  }

  cancel(_id: number): void {
    this.cb = null;
  }

  /** Is a frame currently scheduled? (Frozen-rAF tests assert false-after-freeze.) */
  get pending(): boolean {
    return this.cb !== null;
  }

  /** Deliver one frame at timestamp `nowMs`. No-op if nothing is scheduled. */
  step(nowMs: number): void {
    const cb = this.cb;
    this.cb = null;
    if (cb) {
      this.framesDelivered++;
      cb(nowMs);
    }
  }

  /**
   * Drive a full ramp: repeatedly step in `dtMs` increments from `startMs` until
   * no callback re-schedules itself or `maxMs` is reached. Models rAF running
   * freely to completion.
   */
  run(startMs: number, dtMs: number, maxMs: number): void {
    let t = startMs;
    while (this.pending && t <= startMs + maxMs) {
      this.step(t);
      t += dtMs;
    }
  }
}

// ── FakeTimer ───────────────────────────────────────────────────────────────

/**
 * Manual replacement for setTimeout/clearTimeout, used by the controller's
 * stall-recovery watchdog. Unlike `FakeTicker` (rAF — frozen on a hidden tab),
 * a timer keeps firing while backgrounded, which is exactly when stall recovery
 * is needed. The controller arms at most one watchdog at a time, so this fake
 * tracks a single pending callback. Tests call `fire()` to simulate the delay
 * elapsing.
 */
export class FakeTimer {
  private cb: (() => void) | null = null;
  private _id = 0;
  /** Delay (ms) requested for the currently-pending timer, or null. */
  pendingMs: number | null = null;

  set(fn: () => void, ms: number): number {
    this.cb = fn;
    this.pendingMs = ms;
    return ++this._id;
  }

  clear(_handle: unknown): void {
    this.cb = null;
    this.pendingMs = null;
  }

  /** Is a timer currently armed? */
  get pending(): boolean {
    return this.cb !== null;
  }

  /** Fire the pending timer (no-op if none armed). */
  fire(): void {
    const cb = this.cb;
    this.cb = null;
    this.pendingMs = null;
    if (cb) cb();
  }
}

// ── FakeMediaSession ──────────────────────────────────────────────────────────

export interface FakeMetadata {
  title?: string;
  artist?: string;
  album?: string;
  artwork?: { src: string; sizes?: string }[];
}

export interface FakePositionState {
  duration: number;
  playbackRate: number;
  position: number;
}

type MediaSessionAction =
  | 'play'
  | 'pause'
  | 'nexttrack'
  | 'previoustrack'
  | 'seekto';

/**
 * Records playbackState assignments, metadata pushes, and action-handler
 * registrations. Tests trigger a handler with `invoke(action, details)` to
 * simulate a lock-screen / AirPods control press.
 */
export class FakeMediaSession {
  playbackState: 'none' | 'paused' | 'playing' = 'none';
  metadata: FakeMetadata | null = null;

  /** History of every playbackState assignment, in order. */
  playbackStateHistory: ('none' | 'paused' | 'playing')[] = [];
  /** History of every metadata push, in order. */
  metadataHistory: FakeMetadata[] = [];
  /** How many times each action handler has been (re-)registered. */
  handlerRegistrations: Record<string, number> = {};
  /**
   * History of every setPositionState call, in order. `undefined` entries
   * record a cleared state (duration unknown). The controller guards against
   * NaN/Infinity before calling, so tests assert every recorded numeric field
   * is finite.
   */
  positionStateHistory: (FakePositionState | undefined)[] = [];
  /** Most recent position state (or undefined if cleared / never set). */
  positionState: FakePositionState | undefined = undefined;

  private handlers = new Map<MediaSessionAction, ((details?: { seekTime?: number }) => void) | null>();

  setPlaybackState(state: 'none' | 'paused' | 'playing'): void {
    this.playbackState = state;
    this.playbackStateHistory.push(state);
  }

  setMetadata(meta: FakeMetadata): void {
    this.metadata = meta;
    this.metadataHistory.push(meta);
  }

  setActionHandler(action: MediaSessionAction, handler: ((details?: { seekTime?: number }) => void) | null): void {
    this.handlers.set(action, handler);
    this.handlerRegistrations[action] = (this.handlerRegistrations[action] ?? 0) + 1;
  }

  setPositionState(state?: FakePositionState): void {
    this.positionState = state;
    this.positionStateHistory.push(state);
  }

  /** Simulate the OS invoking a registered handler. Throws if none registered. */
  invoke(action: MediaSessionAction, details?: { seekTime?: number }): void {
    const h = this.handlers.get(action);
    if (!h) throw new Error(`no handler registered for ${action}`);
    h(details);
  }

  /** Whether an action currently has a handler. */
  has(action: MediaSessionAction): boolean {
    return !!this.handlers.get(action);
  }
}
