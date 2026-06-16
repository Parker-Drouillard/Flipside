import { describe, it, expect, beforeEach } from 'vitest';
import { PlaybackController } from './controller';
import type { ControllerDeps, ElementHandle, PositionUpdate } from './controller';
import { FakeAudio, FakeTicker, FakeMediaSession, FakeTimer, OpLog } from './fakes';
import type { StorePort } from './commands';
import type { AdvanceResult } from './store';
import type { Track } from './queue';

// ── Test scaffolding ─────────────────────────────────────────────────────────

const track = (id: string, durationSec = 100): Track => ({
  id,
  title: id,
  artist: 'artist',
  album: 'album',
  durationSec,
  coverArtId: id
});

/** A fake StorePort whose peekAdvance is scriptable per call. */
class FakeStorePort implements StorePort {
  // Calls recorded for assertions.
  reflectCalls: boolean[] = [];
  progressCalls = 0;
  consumeRestoreCalls = 0;
  persistCalls: number[] = [];
  peekCalls: ('skip' | 'completed')[] = [];
  fetchCalls = 0;
  requestUpNextCalls = 0;

  /** Queue of results returned by peekAdvance, FIFO. */
  private peekQueue: AdvanceResult[] = [];
  /** Default when the queue is exhausted. */
  private defaultPeek: AdvanceResult = { kind: 'stop' };
  /** Queue of results returned by fetchNext. */
  private fetchQueue: (Track | null)[] = [];

  scriptPeek(...results: AdvanceResult[]): void {
    this.peekQueue.push(...results);
  }
  scriptFetch(...tracks: (Track | null)[]): void {
    this.fetchQueue.push(...tracks);
  }
  setDefaultPeek(r: AdvanceResult): void {
    this.defaultPeek = r;
  }

  peekAdvance(reason: 'skip' | 'completed'): AdvanceResult {
    this.peekCalls.push(reason);
    return this.peekQueue.shift() ?? this.defaultPeek;
  }
  async fetchNext(): Promise<Track | null> {
    this.fetchCalls++;
    return this.fetchQueue.shift() ?? null;
  }
  reflectPlaying(playing: boolean): void {
    this.reflectCalls.push(playing);
  }
  reportProgress(): void {
    this.progressCalls++;
  }
  requestUpNext(): void {
    this.requestUpNextCalls++;
  }
  consumeRestore(): void {
    this.consumeRestoreCalls++;
  }
  persistNow(elapsedSec: number): void {
    this.persistCalls.push(elapsedSec);
  }
}

/** Manually-advanceable clock so throttle windows are deterministic. */
class FakeClock {
  ms = 0;
  now = (): number => this.ms;
  advance(dt: number): void {
    this.ms += dt;
  }
}

interface Harness {
  controller: PlaybackController;
  a: FakeAudio;
  b: FakeAudio;
  log: OpLog;
  ticker: FakeTicker;
  timer: FakeTimer;
  ms: FakeMediaSession;
  port: FakeStorePort;
  positions: PositionUpdate[];
  clock: FakeClock;
  /** Diagnostics emitted by the controller (stall / play_rejected / stall_recovered). */
  diags: Array<{ event: 'stall' | 'play_rejected' | 'stall_recovered'; detail?: { trackId?: string | null; positionSec?: number; detail?: string } }>;
  /** The element currently in the active slot (resolves through swaps). */
}

function makeHarness(opts: { crossfadeSec?: number; withMedia?: boolean } = {}): Harness {
  const log = new OpLog();
  const a = new FakeAudio('A', log);
  const b = new FakeAudio('B', log);
  const ticker = new FakeTicker();
  const timer = new FakeTimer();
  const ms = new FakeMediaSession();
  const port = new FakeStorePort();
  const positions: PositionUpdate[] = [];
  const clock = new FakeClock();
  const diags: Harness['diags'] = [];
  const deps: ControllerDeps = {
    elements: [a as unknown as ElementHandle, b as unknown as ElementHandle],
    ticker,
    timer,
    now: clock.now,
    mediaSession: opts.withMedia === false ? null : ms,
    streamUrl: (id) => `/api/stream/${id}`,
    port,
    onPosition: (p) => positions.push(p),
    crossfadeSec: opts.crossfadeSec ?? 0,
    onDiagnostic: (event, detail) => diags.push({ event, detail })
  };
  const controller = new PlaybackController(deps);
  return { controller, a, b, log, ticker, timer, ms, port, positions, clock, diags };
}

beforeEach(() => {
  // FakeAudio/Ticker/MediaSession are per-harness; nothing global to reset.
});

// ── Slot machine transitions ──────────────────────────────────────────────────

describe('slot machine transitions', () => {
  it('starts idle; load enters single mode with element A active', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    expect(h.controller.currentTrackId).toBe('t1');
    // A is the element that received src + play.
    expect(h.log.ofEl('A').some((e) => e.op === 'src' && e.arg === '/api/stream/t1')).toBe(true);
    expect(h.log.ofEl('A').some((e) => e.op === 'play')).toBe(true);
    expect(h.log.ofEl('B').some((e) => e.op === 'play')).toBe(false);
  });

  it('syncUpNext arms standby (B) with preload src; resetStandby clears it', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2'), false);
    expect(h.b.src).toBe('/api/stream/t2');
    // Re-arming with null clears standby (resetStandby is the only clearer).
    h.controller.syncUpNext(null, false);
    expect(h.b.src).toBe('');
  });

  it('swap on cutToTrack when standby is armed+ready: B becomes active', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2'), false);
    h.b.ready(); // readyState >= 2
    h.port.scriptPeek({ kind: 'track', track: track('t2') });
    void h.controller.advance('completed');
    h.b.resolvePlay();
    expect(h.controller.currentTrackId).toBe('t2');
    // B played; A was not re-src'd (swap, not hard-cut).
    expect(h.log.ofEl('B').some((e) => e.op === 'play')).toBe(true);
  });

  it('hard-cut when standby NOT ready: active element gets new src', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    // standby not armed/ready
    h.port.scriptPeek({ kind: 'track', track: track('t2') });
    void h.controller.advance('completed');
    h.a.resolvePlay();
    expect(h.controller.currentTrackId).toBe('t2');
    expect(h.a.src).toBe('/api/stream/t2');
  });
});

// ── Invariant: pure event sequences produce zero element commands ─────────────

describe('invariant: reflections never command', () => {
  it('arbitrary pure-event sequences after load produce zero new element ops', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    const opsBefore = h.log.entries.length;

    // Fire a barrage of element events (play/pause/timeupdate) — these are pure
    // reflections; none may issue an element command (src/play/pause/volume).
    for (let i = 0; i < 20; i++) {
      h.a.currentTime = i * 2;
      h.a.emit('timeupdate');
      h.a.emit('play');
    }
    h.a.flush();

    const newOps = h.log.entries.slice(opsBefore);
    const commandOps = newOps.filter((e) =>
      e.op === 'src' || e.op === 'play' || e.op === 'pause' || e.op === 'volume' || e.op === 'currentTime'
    );
    expect(commandOps).toEqual([]);
  });
});

// ── C1: oscillation detector ──────────────────────────────────────────────────

describe('C1 oscillation (rapid pause/unpause)', () => {
  it('pause then play before events deliver → one element pause + one play, no commands after pure events', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.log.clear();

    // Rapid intent flips before any element event is delivered.
    h.controller.pauseIntent();
    h.controller.playIntent();

    expect(h.log.count('pause')).toBe(1);
    expect(h.log.count('play')).toBe(1);

    // Now the element events for those ops arrive — pure reflections, no commands.
    h.a.resolvePlay();
    h.a.emit('pause'); // from the pauseIntent
    h.a.emit('play'); // from the playIntent
    h.a.flush();

    expect(h.log.count('pause')).toBe(1);
    expect(h.log.count('play')).toBe(1);
  });
});

// ── C2: play() rejection (iOS NotAllowedError) ────────────────────────────────

describe('C2 play() rejection', () => {
  it('rejected play() → paused state, exactly one attempt', async () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    expect(h.log.count('play')).toBe(1);
    h.a.rejectPlay();
    await Promise.resolve();
    await Promise.resolve();
    // Converged to paused; reflected to store; no retry.
    expect(h.port.reflectCalls).toContain(false);
    expect(h.ms.playbackState).toBe('paused');
    expect(h.log.count('play')).toBe(1);
  });
});

// ── C3: pause/emptied events after src change ─────────────────────────────────

describe('C3 src-change pause is expected', () => {
  it('pause event caused by src change does not flip intent', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.port.reflectCalls = [];

    // Load a new track → src change. The element fires a spurious pause.
    h.port.scriptPeek({ kind: 'track', track: track('t2') });
    void h.controller.advance('skip');
    h.a.resolvePlay();
    // The src-change pause arrives.
    h.a.emit('pause');
    h.a.flush();

    // intent stays playing; no reflectPlaying(false) from the expected pause.
    expect(h.port.reflectCalls).not.toContain(false);
  });
});

// ── C4: ended during fade / late ended from inactive slot / frozen ticker ─────

describe('C4 ended during fade', () => {
  it('ended on outgoing element during fade → no double advance', () => {
    const h = makeHarness({ crossfadeSec: 10 });
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.controller.syncUpNext(track('t2', 100), true);
    h.b.ready();
    // Enter fade window.
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    h.a.currentTime = 95;
    h.a.emit('timeupdate');
    h.a.flush();
    h.b.resolvePlay();
    expect(h.port.peekCalls.length).toBe(1); // committed once at fade start

    // Late natural ended from the OLD active element (now outgoing).
    h.a.emit('ended');
    h.a.flush();
    expect(h.port.peekCalls.length).toBe(1); // no second advance
  });

  it('C4b frozen ticker + ACTIVE (incoming) element natural ended → advance still completes', async () => {
    // The real frozen-rAF bug: iOS freezes the ramp callback on a locked phone,
    // so the fade never finishes. The NEW (incoming, now-active) track then
    // reaches its own natural end while mode is still 'fading'. Previously
    // onEnded RETURNED without advancing → music stops. It must instead abandon
    // the stalled fade and advance to the track AFTER the committed one.
    const h = makeHarness({ crossfadeSec: 10 });
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.controller.syncUpNext(track('t2', 100), true);
    h.b.ready();
    // Fade-start commit advances to t2 (B becomes active).
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    h.a.currentTime = 95;
    h.a.emit('timeupdate');
    h.a.flush();
    h.b.resolvePlay();
    expect(h.controller.currentTrackId).toBe('t2');
    expect(h.ticker.pending).toBe(true); // ramp scheduled but ticker is frozen

    // Ticker NEVER fires (frozen rAF). The active/incoming element (B, now t2)
    // reaches its natural end while still in fade mode.
    h.b.duration = 100;
    h.b.ended = true;
    h.port.scriptPeek({ kind: 'track', track: track('t3', 100) });
    h.b.emit('ended');
    h.b.flush();
    await Promise.resolve();
    h.a.resolvePlay(); // hard-cut into the formerly-outgoing element

    // The stalled fade was abandoned and the advance completed to t3.
    expect(h.port.peekCalls.length).toBe(2);
    expect(h.controller.currentTrackId).toBe('t3');
  });
});

// ── C5: restore-seek guard ────────────────────────────────────────────────────

describe('C5 restore-seek', () => {
  it('applies seek once, clamped to duration-2, consume-once', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: false, resumeAtSec: 50, expectId: 't1' });
    h.a.duration = 100;
    h.a.emit('loadedmetadata');
    h.a.flush();
    expect(h.a.currentTime).toBe(50);
    expect(h.port.consumeRestoreCalls).toBe(1);

    // Duplicate loadedmetadata must not re-seek or re-consume.
    h.a.setCurrentTime(50); // reset log noise aside
    const consumeBefore = h.port.consumeRestoreCalls;
    h.a.emit('loadedmetadata');
    h.a.flush();
    expect(h.port.consumeRestoreCalls).toBe(consumeBefore);
  });

  it('clamps a stale seek beyond duration to duration-2', () => {
    const h = makeHarness();
    h.controller.load(track('short', 10), { autoplay: false, resumeAtSec: 180, expectId: 'short' });
    h.a.duration = 10;
    h.a.emit('loadedmetadata');
    h.a.flush();
    expect(h.a.currentTime).toBe(8); // duration - 2
  });

  it('discards seek when the loading track is not the expected track', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: false, resumeAtSec: 50, expectId: 'WRONG' });
    h.a.duration = 100;
    h.a.emit('loadedmetadata');
    h.a.flush();
    // currentTime never seeked; restore consumed (discarded).
    expect(h.a.currentTime).toBe(0);
    expect(h.port.consumeRestoreCalls).toBe(1);
  });
});

// ── C6: error/stalled on active vs standby ────────────────────────────────────

describe('C6 error/stalled classification', () => {
  it('error on active element while PAUSED converges to paused', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: false }); // no play intent
    h.port.reflectCalls = [];
    h.a.emit('error');
    h.a.flush();
    expect(h.port.reflectCalls).toContain(false);
    expect(h.ms.playbackState).toBe('paused');
  });

  it('error on standby (preload) element is ignored', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2'), false);
    h.port.reflectCalls = [];
    // Error fires on the standby element B.
    h.b.emit('error');
    h.b.emit('stalled');
    h.b.flush();
    expect(h.port.reflectCalls).not.toContain(false);
  });
});

// ── C7: restore→short-track cascade halts (breaker via port) ──────────────────

describe('C7 restore→short-track cascade', () => {
  it('breaker stop result halts without bogus feedback loop', async () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    // The port (with its breaker) returns stop on the runaway completed advance.
    h.port.scriptPeek({ kind: 'stop' });
    await h.controller.advance('completed');
    expect(h.ms.playbackState).toBe('paused');
    // No further peekAdvance was issued by the controller (it applied stop).
    expect(h.port.peekCalls.length).toBe(1);
  });
});

// ── C8: Media Session handlers ────────────────────────────────────────────────

describe('C8 Media Session handlers', () => {
  it('handlers re-registered after every metadata set (iOS drops them), idempotently', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    const playRegsAfterLoad = h.ms.handlerRegistrations['play'];
    h.port.scriptPeek({ kind: 'track', track: track('t2') });
    void h.controller.advance('skip');
    h.a.resolvePlay();
    // Re-registered on the metadata replacement (some iOS builds drop handlers
    // when MediaMetadata is replaced — re-asserting them keeps next/back live).
    expect(h.ms.handlerRegistrations['play']).toBeGreaterThan(playRegsAfterLoad);
    // Registration is idempotent: exactly one live handler per action (never
    // stacked), so a single invoke fires exactly one handler.
    expect(h.ms.has('play')).toBe(true);
    expect(h.ms.has('nexttrack')).toBe(true);
    expect(h.ms.has('previoustrack')).toBe(true);
  });

  it('element op is synchronous pre-await on play handler; playbackState asserted', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: false });
    h.log.clear();
    h.ms.invoke('play');
    // play() called synchronously inside the handler (before any await resolves).
    expect(h.log.count('play')).toBe(1);
    expect(h.ms.playbackState).toBe('playing');
    h.a.resolvePlay();
  });

  it('playbackState asserted on pause (re-asserts metadata too)', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    const metaBefore = h.ms.metadataHistory.length;
    h.ms.invoke('pause');
    expect(h.ms.playbackState).toBe('paused');
    // metadata re-asserted on pause (iOS keep-alive).
    expect(h.ms.metadataHistory.length).toBeGreaterThan(metaBefore);
  });

  it('refreshMediaSession and handleVisibilityVisible re-assert metadata', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    const before = h.ms.metadataHistory.length;
    h.controller.handleVisibilityVisible();
    expect(h.ms.metadataHistory.length).toBeGreaterThan(before);
  });
});

// ── C9: external pause (AirPods) ──────────────────────────────────────────────

describe('C9 external pause', () => {
  it('external pause flips intent exactly once; expected pauses ignored', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    // The src-change pause from load fires first and is consumed as expected.
    h.a.emit('pause');
    h.a.flush();
    h.a.resolvePlay();
    h.port.reflectCalls = [];

    // External pause (no expectation registered) — flips intent.
    h.a.paused = true;
    h.a.emit('pause');
    h.a.flush();
    expect(h.port.reflectCalls).toEqual([false]);

    // A controller-initiated pause authoritatively reflects(false) exactly once
    // (Critical 1), and the element's resulting expected pause event must NOT
    // add a second reflect.
    h.port.reflectCalls = [];
    h.controller.pauseIntent(); // authoritative reflect(false) + registers expectation
    expect(h.port.reflectCalls).toEqual([false]);
    h.port.reflectCalls = [];
    h.a.emit('pause'); // the expected pause event — must not reflect again
    h.a.flush();
    expect(h.port.reflectCalls).toEqual([]);
  });
});

// ── C10: dislike-skip end-to-end ──────────────────────────────────────────────

describe('C10 dislike-skip end-to-end', () => {
  it('advance(skip) drives a hard-cut to the next track', async () => {
    const h = makeHarness();
    h.controller.load(track('s1'), { autoplay: true });
    h.a.resolvePlay();
    h.port.scriptPeek({ kind: 'track', track: track('s2') });
    await h.controller.advance('skip');
    h.a.resolvePlay();
    expect(h.controller.currentTrackId).toBe('s2');
    expect(h.port.peekCalls).toContain('skip');
  });

  it('advance(skip) with fetch result fetches then cuts', async () => {
    const h = makeHarness();
    h.controller.load(track('s1'), { autoplay: true });
    h.a.resolvePlay();
    h.port.scriptPeek({ kind: 'fetch' });
    h.port.scriptFetch(track('s2'));
    await h.controller.advance('skip');
    h.a.resolvePlay();
    expect(h.port.fetchCalls).toBe(1);
    expect(h.controller.currentTrackId).toBe('s2');
  });
});

// ── C11: preload ownership across removeAt / jumpTo / fade-arm ─────────────────

describe('C11 preload ownership', () => {
  it('re-arming standby with a different track replaces the preload (no leak)', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2'), false);
    expect(h.b.src).toBe('/api/stream/t2');
    // removeAt of the armed track → store re-issues upNext with the NEW next.
    h.controller.syncUpNext(track('t3'), false);
    expect(h.b.src).toBe('/api/stream/t3');
  });

  it('jumpTo (load) clears a stale standby preload', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2'), false);
    // jumpTo arrives as a fresh load; standby must be reset on the next upNext.
    h.controller.load(track('t5'), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t6'), false);
    expect(h.b.src).toBe('/api/stream/t6');
  });

  it('after fade completes, standby slot is cleared and re-armable', () => {
    const h = makeHarness({ crossfadeSec: 10 });
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.controller.syncUpNext(track('t2', 100), true);
    h.b.ready();
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    h.a.currentTime = 95;
    h.a.emit('timeupdate');
    h.a.flush();
    h.b.resolvePlay();
    // Run the ramp to completion.
    h.ticker.run(1000, 100, 11000);
    // Standby (now element A) is clear and can be re-armed.
    h.controller.syncUpNext(track('t3', 100), true);
    expect(h.a.src).toBe('/api/stream/t3');
    expect(h.controller.currentTrackId).toBe('t2');
  });
});

// ── Fade commit-at-start semantics ────────────────────────────────────────────

describe('fade commit-at-start', () => {
  it('commits advance + media-session update the moment the window opens', () => {
    const h = makeHarness({ crossfadeSec: 10 });
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.controller.syncUpNext(track('t2', 100), true);
    h.b.ready();
    const metaBefore = h.ms.metadataHistory.length;
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    h.a.currentTime = 91; // inside the 10s window
    h.a.emit('timeupdate');
    h.a.flush();
    h.b.resolvePlay();
    // Committed: new track active, media session updated to t2.
    expect(h.controller.currentTrackId).toBe('t2');
    expect(h.ms.metadataHistory.length).toBeGreaterThan(metaBefore);
    expect(h.ms.metadataHistory.at(-1)?.title).toBe('t2');
  });

  it('does not fade when standby not crossfade-eligible (preload only)', () => {
    const h = makeHarness({ crossfadeSec: 10 });
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.controller.syncUpNext(track('t2', 100), false); // not eligible
    h.b.ready();
    h.a.currentTime = 95;
    h.a.emit('timeupdate');
    h.a.flush();
    // No fade committed.
    expect(h.port.peekCalls.length).toBe(0);
    expect(h.controller.currentTrackId).toBe('t1');
  });

  it('user pause mid-fade abandons the ramp without double-advancing', () => {
    const h = makeHarness({ crossfadeSec: 10 });
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.controller.syncUpNext(track('t2', 100), true);
    h.b.ready();
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    h.a.currentTime = 95;
    h.a.emit('timeupdate');
    h.a.flush();
    h.b.resolvePlay();
    expect(h.controller.currentTrackId).toBe('t2');
    // Pause mid-ramp.
    h.controller.pauseIntent();
    expect(h.ticker.pending).toBe(false); // ramp cancelled
    expect(h.port.peekCalls.length).toBe(1); // still only one advance
  });
});

// ── C12: iOS Now-Playing positionState ────────────────────────────────────────

/** Every recorded numeric field must be finite (iOS throws otherwise). */
function assertNoBadPositionStates(ms: FakeMediaSession): void {
  for (const s of ms.positionStateHistory) {
    if (s === undefined) continue; // cleared state is valid
    expect(Number.isFinite(s.duration)).toBe(true);
    expect(Number.isFinite(s.position)).toBe(true);
    expect(Number.isFinite(s.playbackRate)).toBe(true);
    expect(s.duration).toBeGreaterThan(0);
    expect(s.position).toBeGreaterThanOrEqual(0);
    expect(s.position).toBeLessThanOrEqual(s.duration);
  }
}

describe('C12 positionState (iOS Now Playing scrubber)', () => {
  it('pushes a sane positionState once metadata duration is known (loadedmetadata)', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.a.currentTime = 0;
    h.a.emit('loadedmetadata');
    h.a.flush();
    const last = h.ms.positionState;
    expect(last).toBeDefined();
    expect(last?.duration).toBe(100);
    expect(last?.playbackRate).toBe(1); // playing
    assertNoBadPositionStates(h.ms);
  });

  it('pushes positionState after a seek with the sought position', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.controller.seek(42);
    expect(h.ms.positionState?.position).toBe(42);
    expect(h.ms.positionState?.duration).toBe(100);
    assertNoBadPositionStates(h.ms);
  });

  it('seek pushes positionState immediately (bypasses throttle)', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    const histBefore = h.ms.positionStateHistory.length;
    // No clock advance — within any throttle window. The seek must still push.
    h.controller.seek(30);
    expect(h.ms.positionStateHistory.length).toBe(histBefore + 1);
    expect(h.ms.positionState?.position).toBe(30);
    assertNoBadPositionStates(h.ms);
  });

  it('pause pushes a frozen positionState immediately (bypasses throttle)', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.a.currentTime = 12;
    const histBefore = h.ms.positionStateHistory.length;
    // No clock advance — the immediate pause push must not be throttled.
    h.controller.pauseIntent();
    expect(h.ms.positionStateHistory.length).toBeGreaterThan(histBefore);
    expect(h.ms.positionState?.position).toBe(12);
    expect(h.ms.positionState?.duration).toBe(100);
    expect(h.ms.positionState?.playbackRate).toBe(0); // frozen scrubber
    assertNoBadPositionStates(h.ms);
  });

  it('resume (play intent) pushes a live positionState immediately (bypasses throttle)', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.a.currentTime = 8;
    h.controller.pauseIntent();
    const histBefore = h.ms.positionStateHistory.length;
    // No clock advance — the immediate resume push must not be throttled.
    h.controller.playIntent();
    expect(h.ms.positionStateHistory.length).toBeGreaterThan(histBefore);
    expect(h.ms.positionState?.position).toBe(8);
    expect(h.ms.positionState?.playbackRate).toBe(1); // un-frozen scrubber
    assertNoBadPositionStates(h.ms);
  });

  it('pushes positionState on a swap (gapless cut)', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2', 120), false);
    h.b.ready();
    h.b.duration = 120;
    const histBefore = h.ms.positionStateHistory.length;
    h.port.scriptPeek({ kind: 'track', track: track('t2', 120) });
    void h.controller.advance('completed');
    h.b.resolvePlay();
    expect(h.ms.positionStateHistory.length).toBeGreaterThan(histBefore);
    expect(h.ms.positionState?.duration).toBe(120);
    assertNoBadPositionStates(h.ms);
  });

  it('pushes positionState on fade-commit swap', () => {
    const h = makeHarness({ crossfadeSec: 10 });
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.controller.syncUpNext(track('t2', 100), true);
    h.b.ready();
    h.b.duration = 100;
    const histBefore = h.ms.positionStateHistory.length;
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    h.a.currentTime = 91;
    h.a.emit('timeupdate');
    h.a.flush();
    h.b.resolvePlay();
    expect(h.ms.positionStateHistory.length).toBeGreaterThan(histBefore);
    assertNoBadPositionStates(h.ms);
  });

  it('the timeupdate position throttle constant is 1000ms (near-live lock-screen)', () => {
    // The OS scrubber must update ~1/sec while playing. Guard the constant so a
    // regression back to a laggy 5s window is caught.
    expect(
      (PlaybackController as unknown as { POSITION_THROTTLE_MS: number }).POSITION_THROTTLE_MS
    ).toBe(1000);
  });

  it('throttles timeupdate-driven positionState pushes to ~1s', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.a.emit('loadedmetadata');
    h.a.flush();
    const histAfterLoad = h.ms.positionStateHistory.length;

    // Two timeupdates inside the same 1s window push at most once more.
    h.clock.advance(300);
    h.a.currentTime = 1;
    h.a.emit('timeupdate');
    h.a.flush();
    h.clock.advance(300); // 600ms total, still < 1s window
    h.a.currentTime = 2;
    h.a.emit('timeupdate');
    h.a.flush();
    expect(h.ms.positionStateHistory.length).toBe(histAfterLoad); // throttled out

    // Cross the 1s boundary → exactly one more push.
    h.clock.advance(500); // now 1.1s since the load push
    h.a.currentTime = 3;
    h.a.emit('timeupdate');
    h.a.flush();
    expect(h.ms.positionStateHistory.length).toBe(histAfterLoad + 1);
    expect(h.ms.positionState?.position).toBe(3);
    assertNoBadPositionStates(h.ms);
  });

  it('never pushes a NaN/Infinity positionState (duration unknown ⇒ cleared)', () => {
    const h = makeHarness();
    // Load with a track that has no duration metadata; element duration is NaN
    // (real <audio> reports NaN before loadedmetadata).
    h.controller.load({ ...track('t1'), durationSec: 0 }, { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = NaN;
    h.a.currentTime = NaN;
    h.a.emit('timeupdate');
    h.a.flush();
    // No numeric positionState with bad fields was ever recorded; any push with
    // an unknown duration is a cleared (undefined) state.
    assertNoBadPositionStates(h.ms);
    for (const s of h.ms.positionStateHistory) {
      if (s !== undefined) expect(Number.isFinite(s.duration)).toBe(true);
    }
  });

  it('playbackRate is 0 while paused, 1 while playing', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.controller.seek(10);
    expect(h.ms.positionState?.playbackRate).toBe(1);
    h.controller.pauseIntent();
    h.controller.seek(20);
    expect(h.ms.positionState?.playbackRate).toBe(0);
  });
});

// ── C13: swap ordering for session continuity ─────────────────────────────────

describe('C13 swap ordering (session continuity)', () => {
  it('instant swap: incoming play() precedes outgoing pause; outgoing src is NOT cleared', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2', 100), false);
    h.b.ready();
    expect(h.b.src).toBe('/api/stream/t2');
    h.log.clear();
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    void h.controller.advance('completed');
    h.b.resolvePlay();

    // Incoming (B) play happens before outgoing (A) pause — never a moment with
    // zero live elements.
    const incPlay = h.log.ofEl('B').find((e) => e.op === 'play');
    const outPause = h.log.ofEl('A').find((e) => e.op === 'pause');
    expect(incPlay).toBeDefined();
    expect(outPause).toBeDefined();
    expect(incPlay!.seq).toBeLessThan(outPause!.seq);

    // No src='' on the outgoing element at swap time — it is parked with src
    // intact so the Media Session stays anchored.
    const outSrcCleared = h.log
      .ofEl('A')
      .some((e) => e.op === 'src' && e.arg === '');
    expect(outSrcCleared).toBe(false);
    expect(h.a.src).toBe('/api/stream/t1'); // parked, src retained
  });

  it('fade-commit swap: incoming play() precedes any outgoing pause; no outgoing src clear at swap', () => {
    const h = makeHarness({ crossfadeSec: 10 });
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.controller.syncUpNext(track('t2', 100), true);
    h.b.ready();
    h.log.clear();
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    h.a.currentTime = 91;
    h.a.emit('timeupdate');
    h.a.flush();
    h.b.resolvePlay();

    // At fade-START the incoming element plays; the outgoing element is NOT
    // paused yet (it ramps down). So there must be an inc play and no out pause
    // and no out src clear at swap time.
    const incPlay = h.log.ofEl('B').find((e) => e.op === 'play');
    expect(incPlay).toBeDefined();
    const outPauseAtSwap = h.log.ofEl('A').find((e) => e.op === 'pause');
    expect(outPauseAtSwap).toBeUndefined();
    const outSrcCleared = h.log.ofEl('A').some((e) => e.op === 'src' && e.arg === '');
    expect(outSrcCleared).toBe(false);
    expect(h.a.src).toBe('/api/stream/t1');
  });

  it('fade ramp completion parks the outgoing element (pause after incoming play) without clearing its src until re-arm', () => {
    const h = makeHarness({ crossfadeSec: 10 });
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.controller.syncUpNext(track('t2', 100), true);
    h.b.ready();
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    h.a.currentTime = 91;
    h.a.emit('timeupdate');
    h.a.flush();
    h.b.resolvePlay();

    const incPlay = h.log.ofEl('B').find((e) => e.op === 'play');
    // Run the ramp to completion → finishFade parks A.
    h.ticker.run(1000, 100, 11000);
    const outPause = h.log.ofEl('A').find((e) => e.op === 'pause');
    expect(outPause).toBeDefined();
    expect(incPlay!.seq).toBeLessThan(outPause!.seq);
    // Parked, src still intact at park time (requestUpNext re-arm clears it; the
    // fake port here does not re-dispatch upNext, so it stays parked).
    expect(h.a.src).toBe('/api/stream/t1');
    expect(h.port.requestUpNextCalls).toBeGreaterThan(0);
  });
});

// ── C15: orphaned-audio elimination (phantom lock-screen playback) ────────────
//
// Regression guard for the production incident: a DIFFERENT song suddenly played
// OVER the current one, invisible in the UI / lock-screen widget, unstoppable
// until force-quit. Root cause: an element with a live src that is NOT the active
// slot (parked-with-src after a swap, or an armed standby preload) self-resumed —
// iOS media events / a buffering autoplay / a stale binding — and onPlay's
// identity guard silently IGNORED it (event from a non-active element), so the
// controller never paused it and never reflected it. INVARIANT enforced here:
//   (1) Any non-active element that emits `play` is force-paused immediately.
//   (2) After a swap, once the incoming (active) element confirms it is live
//       (first playing/timeupdate), the parked outgoing element is fully
//       silenced — paused AND src='' — so it can never produce sound. The single
//       remaining live element keeps the Now-Playing widget anchored.
//   (3) Two rapid advances never leave two src-holding elements.

describe('C15 orphaned-audio elimination', () => {
  it('(a) after a swap, once incoming emits playing/timeupdate, the parked outgoing element has empty src and is paused', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2', 100), false);
    h.b.ready();
    expect(h.b.src).toBe('/api/stream/t2');

    // Swap (instant cut). At swap time A is parked with src intact (continuity).
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    void h.controller.advance('completed');
    h.b.resolvePlay();
    // The continuity window: outgoing A still has its src right after the swap.
    expect(h.a.src).toBe('/api/stream/t1');
    expect(h.a.paused).toBe(true);

    // Incoming (B, now active) confirms it is live → outgoing A is fully silenced.
    h.b.currentTime = 1;
    h.b.emit('timeupdate');
    h.b.flush();

    expect(h.a.src).toBe(''); // no orphan: src cleared
    expect(h.a.paused).toBe(true); // and paused
  });

  it('(a2) fade ramp completion parks the outgoing element, then incoming live confirm silences it (src empty)', () => {
    const h = makeHarness({ crossfadeSec: 10 });
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.controller.syncUpNext(track('t2', 100), true);
    h.b.ready();
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    h.a.currentTime = 91;
    h.a.emit('timeupdate');
    h.a.flush();
    h.b.resolvePlay();
    expect(h.controller.currentTrackId).toBe('t2');
    // During the audible ramp the outgoing element legitimately keeps its src
    // (it is the controlled fade-out tail, not an orphan).
    expect(h.a.src).toBe('/api/stream/t1');

    // Run the ramp to completion → finishFade parks the outgoing element.
    h.ticker.run(1000, 100, 11000);
    expect(h.a.src).toBe('/api/stream/t1'); // parked-with-src (continuity window)

    // Incoming (B, active) confirms it is live → the parked element is silenced.
    h.b.currentTime = 1;
    h.b.emit('timeupdate');
    h.b.flush();
    expect(h.a.src).toBe('');
    expect(h.a.paused).toBe(true);
  });

  it('(b) a parked element emitting `play` out of band is force-paused by the controller', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2', 100), false);
    h.b.ready();
    // Swap so A is the parked (non-active) element with src intact.
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    void h.controller.advance('completed');
    h.b.resolvePlay();
    expect(h.a.src).toBe('/api/stream/t1'); // parked, still has src
    h.log.clear();

    // iOS / stale binding resumes the PARKED element out of band.
    h.a.paused = false;
    h.a.emit('play');
    h.a.flush();

    // The controller force-pauses the orphan immediately (defensive).
    expect(h.log.ofEl('A').some((e) => e.op === 'pause')).toBe(true);
    expect(h.a.paused).toBe(true);
    // The active element (B) was never touched by this defensive pause.
    expect(h.log.ofEl('B').some((e) => e.op === 'pause')).toBe(false);
    // The phantom never reflected playing to the store as the active track.
    expect(h.controller.currentTrackId).toBe('t2');
  });

  it('(b2) a standby preload element emitting `play` out of band is force-paused', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2', 100), false);
    h.b.ready();
    expect(h.b.src).toBe('/api/stream/t2'); // standby armed (B)
    h.log.clear();

    // The standby (preload) element self-starts.
    h.b.paused = false;
    h.b.emit('play');
    h.b.flush();

    expect(h.log.ofEl('B').some((e) => e.op === 'pause')).toBe(true);
    expect(h.b.paused).toBe(true);
  });

  it('(c) two rapid advances never leave two src-holding elements', async () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2', 100), false);
    h.b.ready();

    // First advance: swap to t2 (B active, A parked with src).
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    await h.controller.advance('completed');
    h.b.resolvePlay();

    // B confirms live → A silenced.
    h.b.currentTime = 1;
    h.b.emit('timeupdate');
    h.b.flush();
    expect(h.a.src).toBe('');

    // Arm the next up-next on the now-free standby (A), then a SECOND rapid
    // advance swaps again (A active, B parked with src).
    h.controller.syncUpNext(track('t3', 100), false);
    h.a.ready();
    expect(h.a.src).toBe('/api/stream/t3');
    h.port.scriptPeek({ kind: 'track', track: track('t3', 100) });
    await h.controller.advance('completed');
    h.a.resolvePlay();

    // A confirms live → B (the previous active) silenced.
    h.a.currentTime = 1;
    h.a.emit('timeupdate');
    h.a.flush();

    // At most ONE element ever holds a live src: A (active) has t3, B is empty.
    const aHasSrc = h.a.src !== '';
    const bHasSrc = h.b.src !== '';
    expect(aHasSrc && bHasSrc).toBe(false);
    expect(h.a.src).toBe('/api/stream/t3');
    expect(h.b.src).toBe('');
    expect(h.controller.currentTrackId).toBe('t3');
  });
});

// ── C14: re-assertion cadence on the 'playing' event ──────────────────────────

describe('C14 re-assertion on element playing event', () => {
  it("element 'playing' re-asserts playbackState + metadata + positionState (command-free)", () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.a.currentTime = 7;
    const metaBefore = h.ms.metadataHistory.length;
    const posBefore = h.ms.positionStateHistory.length;
    h.log.clear();

    h.a.emit('play');
    h.a.flush();

    // Re-asserted metadata + positionState; playbackState reflects playing.
    expect(h.ms.metadataHistory.length).toBeGreaterThan(metaBefore);
    expect(h.ms.positionStateHistory.length).toBeGreaterThan(posBefore);
    expect(h.ms.playbackState).toBe('playing');

    // Command-free: the reflect-side re-assert issues NO element ops.
    const elementOps = h.log.entries.filter(
      (e) => e.op === 'src' || e.op === 'play' || e.op === 'pause' || e.op === 'volume' || e.op === 'currentTime'
    );
    expect(elementOps).toEqual([]);
  });
});

// ── destroy ───────────────────────────────────────────────────────────────────

// ── E1: NaN end-time + mid-track reload position preservation ──────────────────
//
// Two coupled UI symptoms from the same flow:
//   (1) the end-time label / seek max showed "NaN:NaN" because a non-finite
//       el.duration (pre-loadedmetadata) and a NaN metadata durationSec slipped
//       through the `||`/`??` resolution chain into the UI + Media Session.
//   (2) a mid-track src reload (toggleLossless / visibility re-assert / stall
//       retry) made the new element report currentTime 0 / duration NaN before
//       loadedmetadata, so the slider snapped to 0 (or showed stale elapsed
//       against a restarted track) instead of resuming at the saved position.

/** Every onPosition update the UI receives must carry finite numbers. */
function assertNoNaNPositions(positions: PositionUpdate[]): void {
  for (const p of positions) {
    expect(Number.isFinite(p.elapsed)).toBe(true);
    expect(Number.isFinite(p.duration)).toBe(true);
  }
}

describe('E1 non-finite duration never reaches the UI / Media Session', () => {
  it('(a) non-finite element duration → onPosition + positionState never receive NaN/Infinity', () => {
    const h = makeHarness();
    // Track metadata has a NaN duration (degenerate row) AND the element reports
    // NaN before loadedmetadata — the double-NaN that leaked "NaN:NaN".
    h.controller.load({ ...track('t1'), durationSec: NaN }, { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = NaN;
    h.a.currentTime = NaN;
    h.a.emit('timeupdate');
    h.a.flush();
    h.a.duration = NaN;
    h.a.emit('loadedmetadata');
    h.a.flush();

    // A misbehaving/live-stream element reports Infinity duration. The OLD `||`
    // resolution chain (Infinity is truthy) let this through to onPosition.
    h.a.duration = Infinity;
    h.a.currentTime = 5;
    h.a.emit('timeupdate');
    h.a.flush();

    // No non-finite value ever pushed to the UI.
    assertNoNaNPositions(h.positions);
    // No bad value ever pushed to the OS (and any numeric positionState is sane).
    assertNoBadPositionStates(h.ms);
  });

  it('(b) seek with a NaN element duration falls back to a finite duration', () => {
    const h = makeHarness();
    h.controller.load({ ...track('t1', 100) }, { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = NaN; // element not ready
    h.controller.seek(10);
    const last = h.positions[h.positions.length - 1];
    expect(Number.isFinite(last.duration)).toBe(true);
    expect(last.duration).toBe(100); // fell back to metadata durationSec
    assertNoNaNPositions(h.positions);
  });
});

describe('E1 mid-track reload preserves position (toggleLossless / re-assert)', () => {
  it('reload mid-track restores the saved position; never a silent reset to 0', () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.a.duration = 100;
    h.a.emit('loadedmetadata');
    h.a.flush();

    // Play to 42s.
    h.a.currentTime = 42;
    h.a.emit('timeupdate');
    h.a.flush();
    expect(h.controller.elapsed).toBe(42);

    // toggleLossless reload: re-load the SAME track with resumeAtSec = current
    // elapsed (this is exactly what Player.toggleLossless does).
    h.controller.load(track('t1', 100), { autoplay: true, resumeAtSec: 42, expectId: 't1' });
    // Real browsers reset the freshly-src'd element: currentTime 0, duration NaN
    // until loadedmetadata. Model that.
    h.a.currentTime = 0;
    h.a.duration = NaN;
    h.a.resolvePlay();

    // Before metadata, the UI must NOT be told the track is at 0 against a stale
    // duration with no plan to restore — and crucially must never see NaN.
    assertNoNaNPositions(h.positions);

    // loadedmetadata arrives → pendingRestore seeks back to 42.
    h.a.duration = 100;
    h.a.emit('loadedmetadata');
    h.a.flush();

    expect(h.a.currentTime).toBe(42); // position preserved, not reset to 0
    const last = h.positions[h.positions.length - 1];
    expect(last.elapsed).toBe(42);
    expect(last.duration).toBe(100);
    assertNoNaNPositions(h.positions);
    assertNoBadPositionStates(h.ms);
  });
});

// ── E2: at most one element ever has a live src AND is unpaused ────────────────
//
// Mobile phantom-playback: lock-screen "next" (nexttrack → advance('skip'),
// which parks the outgoing element with src for continuity) racing with a second
// event during the parked continuity window — another advance, a visibility
// re-assert, or the parked element firing `play` out of band — could leave two
// elements simultaneously holding a non-empty src AND unpaused (two songs at
// once). This drives those interleavings deterministically and asserts the core
// invariant after every step.

/** The E2 invariant: ≤1 element with a non-empty src that is also unpaused. */
function assertAtMostOneAudible(a: FakeAudio, b: FakeAudio): void {
  const aAudible = a.src !== '' && !a.paused;
  const bAudible = b.src !== '' && !b.paused;
  expect(aAudible && bAudible).toBe(false);
}

describe('E2 single-audible-element invariant under racing events', () => {
  it('nexttrack (advance skip) racing a visibility re-assert during the parked window', async () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2', 100), false);
    h.b.ready();

    // Lock-screen NEXT: parks A (src intact) and swaps to B.
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    h.ms.invoke('nexttrack');
    // advance is async (peek is sync, applyResult sync for 'track'); settle it.
    await Promise.resolve();
    h.b.resolvePlay();

    // We are inside the continuity window: A is parked WITH src, B is the new
    // active element. A second event lands NOW (before B confirms live):
    // a visibility-visible re-assert. Then the parked element self-resumes (iOS).
    assertAtMostOneAudible(h.a, h.b);
    h.controller.handleVisibilityVisible();
    assertAtMostOneAudible(h.a, h.b);

    // iOS resumes the parked element out of band during the window.
    h.a.paused = false;
    h.a.emit('play');
    h.a.flush();
    assertAtMostOneAudible(h.a, h.b);

    // B finally confirms live.
    h.b.currentTime = 1;
    h.b.emit('timeupdate');
    h.b.flush();
    assertAtMostOneAudible(h.a, h.b);
    expect(h.a.src).toBe('');
  });

  it('two nexttrack invocations fired in rapid succession (re-entrant lock-screen taps)', async () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2', 100), false);
    h.b.ready();

    // Two rapid nexttrack taps before the first swap's continuity window closes.
    h.port.scriptPeek(
      { kind: 'track', track: track('t2', 100) },
      { kind: 'track', track: track('t3', 100) }
    );
    h.ms.invoke('nexttrack');
    h.ms.invoke('nexttrack'); // fires again before the first advance settles
    await Promise.resolve();
    await Promise.resolve();
    h.b.resolvePlay();
    h.a.resolvePlay();

    assertAtMostOneAudible(h.a, h.b);

    // Whichever element ends up active confirms live.
    if (h.controller.currentTrackId === 't2') {
      h.b.currentTime = 1;
      h.b.emit('timeupdate');
      h.b.flush();
    }
    assertAtMostOneAudible(h.a, h.b);
  });

  it('second swap-advance while the first parked element is still un-silenced (B never confirmed live)', async () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2', 100), false);
    h.b.ready();

    // Advance 1 → swap to B; A parked with src=t1. B is buffering: it never
    // emits playing/timeupdate, so the parked A is NOT silenced (parkedEl=A).
    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    await h.controller.advance('skip');
    h.b.resolvePlay();
    expect(h.a.src).toBe('/api/stream/t1'); // A still parked with src
    expect(h.controller.currentTrackId).toBe('t2');

    // The store arms the next up-next on the standby slot (A) and it becomes
    // ready — this is the gapless preload path.
    h.controller.syncUpNext(track('t3', 100), false);
    h.a.ready();

    // Advance 2 (lock-screen next again) → SWAP path: A becomes active, B parked.
    h.port.scriptPeek({ kind: 'track', track: track('t3', 100) });
    await h.controller.advance('skip');
    h.a.resolvePlay();

    // Right here, before any live-confirm: the parked element from advance-1 and
    // the parked element from advance-2 must not BOTH be audible.
    assertAtMostOneAudible(h.a, h.b);

    // The previously-parked element self-resumes out of band.
    h.b.paused = false;
    h.b.emit('play');
    h.b.flush();
    assertAtMostOneAudible(h.a, h.b);
  });

  it('parked element resumes WITHOUT firing `play`, then a visibility re-assert lands', async () => {
    // The hardest mobile case: iOS resumes a parked-with-src element from the
    // lock screen but does NOT deliver a `play` event to the page, so the
    // event-driven onPlay force-pause never runs. The continuity window is still
    // open (B buffering, not yet live-confirmed). A foreground/visibility
    // re-assert lands — that re-assert must close the window by silencing the
    // parked element, otherwise two elements stay audible (phantom playback).
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2', 100), false);
    h.b.ready();

    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    h.ms.invoke('nexttrack');
    await Promise.resolve();
    h.b.resolvePlay();

    // Parked A self-resumes silently (no `play` event delivered to the page).
    h.a.paused = false;
    expect(h.a.src).toBe('/api/stream/t1');

    // A visibility/foreground re-assert lands while B has NOT confirmed live.
    h.controller.handleVisibilityVisible();

    // INVARIANT: the re-assert must have closed the orphan window — the parked
    // element can no longer be simultaneously audible with the active one.
    assertAtMostOneAudible(h.a, h.b);
  });

  it('parked element fires `play` out of band WHILE a re-assert + second advance interleave', async () => {
    const h = makeHarness();
    h.controller.load(track('t1', 100), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2', 100), false);
    h.b.ready();

    h.port.scriptPeek({ kind: 'track', track: track('t2', 100) });
    h.ms.invoke('nexttrack');
    await Promise.resolve();
    h.b.resolvePlay();

    // Continuity window open (A parked with src). Interleave three events with
    // the parked element NEVER getting a chance to be silenced by B's live
    // confirm in between:
    //   1. parked A self-resumes
    h.a.paused = false;
    h.a.emit('play');
    //   2. a visibility re-assert
    h.controller.handleVisibilityVisible();
    //   3. flush A's play event now (delivered late)
    h.a.flush();
    assertAtMostOneAudible(h.a, h.b);

    // Even if B never confirmed live, the invariant must hold.
    assertAtMostOneAudible(h.a, h.b);
  });
});

describe('destroy', () => {
  it('detaches listeners; subsequent events are inert', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.controller.destroy();
    h.port.reflectCalls = [];
    h.a.emit('pause');
    h.a.emit('ended');
    h.a.flush();
    expect(h.port.reflectCalls).toEqual([]);
    expect(h.port.peekCalls.length).toBe(0);
  });
});

// ── Diagnostics hook (anomaly telemetry) ──────────────────────────────────────

describe('onDiagnostic', () => {
  it('reports a stall (tagged with the trigger) when the ACTIVE element errors/stalls', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.a.currentTime = 37;
    h.a.emit('error');
    h.a.flush();
    expect(h.diags.filter((d) => d.event === 'stall')).toHaveLength(1);
    expect(h.diags[0]).toMatchObject({ event: 'stall', detail: { trackId: 't1', positionSec: 37, detail: 'error' } });
  });

  it('does NOT report a stall for an error on the non-active (standby) element', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2'), false); // arms B (standby)
    h.b.emit('error'); // preload error on standby — not a playback stall
    h.b.flush();
    expect(h.diags).toHaveLength(0);
  });

  it('reports play_rejected (with the rejection name) when play() is refused', async () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.rejectPlay(new DOMException('blocked', 'NotAllowedError'));
    await new Promise<void>((r) => setTimeout(r, 0)); // let the .catch microtask run
    expect(h.diags).toHaveLength(1);
    expect(h.diags[0]).toMatchObject({ event: 'play_rejected', detail: { trackId: 't1', detail: 'NotAllowedError' } });
  });
});

// ── Stall recovery (backgrounded-playback "dies while locked" fix) ────────────
//
// A `stalled` event is the UA's media fetch being starved — the normal symptom
// of a mobile browser suspending a backgrounded tab's network. It is transient
// and (usually) recoverable, so the controller must NOT treat it as a terminal
// stop. It keeps the play intent, surfaces the anomaly, and recovers by
// reloading + seeking back if playback does not resume on its own.

describe('stall recovery', () => {
  it('a stalled active element does NOT converge to paused (keeps play intent)', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.a.emit('play');
    h.a.flush();
    h.port.reflectCalls = [];
    h.a.currentTime = 50;
    h.a.emit('stalled');
    h.a.flush();
    // Did not reflect paused — playback intent is preserved through the hiccup.
    expect(h.port.reflectCalls).not.toContain(false);
    // Still surfaces a stall diagnostic, tagged with the 'stalled' trigger.
    const stalls = h.diags.filter((d) => d.event === 'stall');
    expect(stalls).toHaveLength(1);
    expect(stalls[0]).toMatchObject({ detail: { detail: 'stalled', trackId: 't1', positionSec: 50 } });
  });

  it('arms a recovery watchdog on stall; firing it reloads, seeks back, and replays', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.a.currentTime = 90;
    h.a.emit('stalled');
    h.a.flush();
    expect(h.timer.pending).toBe(true);
    h.log.clear();
    h.timer.fire();
    // Reloaded the active resource and re-issued play.
    expect(h.log.ofEl('A').some((e) => e.op === 'src' && e.arg === '/api/stream/t1')).toBe(true);
    expect(h.log.ofEl('A').some((e) => e.op === 'play')).toBe(true);
    // The seek-back is applied through the restore-seek guard on loadedmetadata.
    h.a.duration = 200;
    h.a.emit('loadedmetadata');
    h.a.flush();
    expect(h.log.ofEl('A').some((e) => e.op === 'currentTime' && e.arg === 90)).toBe(true);
  });

  it('progress after recovery clears the stall and reports stall_recovered', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.a.currentTime = 30;
    h.a.emit('stalled');
    h.a.flush();
    h.timer.fire();
    h.a.resolvePlay();
    h.a.currentTime = 31;
    h.a.emit('timeupdate');
    h.a.flush();
    expect(h.diags.some((d) => d.event === 'stall_recovered')).toBe(true);
    expect(h.timer.pending).toBe(false);
  });

  it('returning to the foreground recovers a pending stall (reload + replay)', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.a.currentTime = 40;
    h.a.emit('stalled');
    h.a.flush();
    h.log.clear();
    h.controller.handleVisibilityVisible();
    expect(h.log.ofEl('A').some((e) => e.op === 'src' && e.arg === '/api/stream/t1')).toBe(true);
    expect(h.log.ofEl('A').some((e) => e.op === 'play')).toBe(true);
  });

  it('resume (playIntent) after a stall reloads the resource instead of bare-playing it', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.a.currentTime = 60;
    h.a.emit('stalled');
    h.a.flush();
    h.log.clear();
    h.controller.playIntent();
    // A bare play() on a starved element is what produced the AbortError; recovery
    // reloads the resource first.
    expect(h.log.ofEl('A').some((e) => e.op === 'src' && e.arg === '/api/stream/t1')).toBe(true);
    expect(h.log.ofEl('A').some((e) => e.op === 'play')).toBe(true);
  });

  it('error while playing attempts recovery (reload + replay), not an immediate stop', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.a.currentTime = 30;
    h.log.clear();
    h.port.reflectCalls = [];
    h.a.emit('error');
    h.a.flush();
    expect(h.log.ofEl('A').some((e) => e.op === 'src' && e.arg === '/api/stream/t1')).toBe(true);
    expect(h.log.ofEl('A').some((e) => e.op === 'play')).toBe(true);
    expect(h.port.reflectCalls).not.toContain(false);
  });

  it('pausing cancels a pending stall recovery', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.a.emit('stalled');
    h.a.flush();
    expect(h.timer.pending).toBe(true);
    h.controller.pauseIntent();
    expect(h.timer.pending).toBe(false);
  });

  it('gives up (converges to paused) after the recovery cap is exhausted', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.a.emit('stalled');
    h.a.flush();
    // Each watchdog fire re-arms for another attempt while the stall persists
    // (recovery play never confirms progress). After the cap, it stops trying.
    h.timer.fire(); // attempt 1
    h.timer.fire(); // attempt 2
    h.timer.fire(); // attempt 3
    h.port.reflectCalls = [];
    h.ms.playbackStateHistory = [];
    h.timer.fire(); // over cap → give up
    expect(h.port.reflectCalls).toContain(false);
    expect(h.ms.playbackState).toBe('paused');
    expect(h.timer.pending).toBe(false);
  });

  it('a stall on the standby (preload) element is ignored', () => {
    const h = makeHarness();
    h.controller.load(track('t1'), { autoplay: true });
    h.a.resolvePlay();
    h.controller.syncUpNext(track('t2'), false); // arms B
    h.b.emit('stalled');
    h.b.flush();
    expect(h.diags).toHaveLength(0);
    expect(h.timer.pending).toBe(false);
  });
});
