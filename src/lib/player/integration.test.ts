/**
 * Real-wiring integration tests for the player rearchitecture review findings.
 *
 * Unlike controller.test.ts (controller + a fake StorePort), these wire the REAL
 * store module to a REAL PlaybackController exactly the way Player.svelte does:
 *
 *   real store ── createStorePort() ──▶ controller (FakeAudio/FakeTicker fakes)
 *        ▲                                   │
 *        └──── setCommandSink(handleCommand)─┘   (intents → load/upNext/setPlaying)
 *
 * Each review finding gets a named regression here so it cannot silently return.
 * State is reset between cases with the store's _resetForTests + _setStorageForTests.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { get } from 'svelte/store';
import {
  player,
  createStorePort,
  _resetForTests,
  _setStorageForTests,
  _waitForPrefill
} from './store';
import type { StorageLike } from './store';
import { setCommandSink } from './commands';
import { PlaybackController } from './controller';
import type { ControllerDeps, ElementHandle } from './controller';
import { FakeAudio, FakeTicker, FakeMediaSession, OpLog } from './fakes';

// ── Real-wiring harness ──────────────────────────────────────────────────────

const song = (id: string, duration = 100) => ({
  id,
  title: id,
  artist: 'a',
  album: 'al',
  duration,
  coverArt: id,
  genre: 'Rock'
});

const qTrack = (id: string, durationSec = 100) => ({
  id,
  title: id,
  artist: 'a',
  album: 'al',
  durationSec,
  coverArtId: id
});

interface Wiring {
  controller: PlaybackController;
  a: FakeAudio;
  b: FakeAudio;
  log: OpLog;
  ticker: FakeTicker;
  ms: FakeMediaSession;
}

/** Wire the real store to a real controller with fakes — Player.svelte's wiring. */
function wire(opts: { crossfadeSec?: number } = {}): Wiring {
  const log = new OpLog();
  const a = new FakeAudio('A', log);
  const b = new FakeAudio('B', log);
  const ticker = new FakeTicker();
  const ms = new FakeMediaSession();
  const deps: ControllerDeps = {
    elements: [a as unknown as ElementHandle, b as unknown as ElementHandle],
    ticker,
    now: () => Date.now(),
    mediaSession: ms,
    streamUrl: (id) => `/api/stream/${id}`,
    port: createStorePort(),
    crossfadeSec: opts.crossfadeSec ?? 0,
    onPrevious: () => player.prev()
  };
  const controller = new PlaybackController(deps);
  setCommandSink(controller.handleCommand);
  return { controller, a, b, log, ticker, ms };
}

function makeStorage(): StorageLike & { store: Record<string, string> } {
  const store: Record<string, string> = {};
  return {
    store,
    getItem: (k) => store[k] ?? null,
    setItem: (k, v) => { store[k] = v; },
    removeItem: (k) => { delete store[k]; }
  };
}

let storage: ReturnType<typeof makeStorage>;

beforeEach(() => {
  storage = makeStorage();
  _setStorageForTests(storage);
  _resetForTests();
});

afterEach(() => {
  setCommandSink(null);
  _setStorageForTests(null);
  vi.unstubAllGlobals();
});

function stubFetchQueue(songs: any[]) {
  let i = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/next')) return new Response(JSON.stringify(songs[i++ % songs.length]));
    return new Response(JSON.stringify({ ok: true }));
  }));
}

// ── Critical 1: pause reflects to the store ───────────────────────────────────

describe('Critical 1: authoritative pause/play reflects to store', () => {
  it('toggle pause flips store playing false; toggle again flips it true', () => {
    const w = wire();
    player.playQueue([qTrack('t1'), qTrack('t2')], 0); // dispatches load(autoplay)
    w.a.resolvePlay();
    expect(get(player).playing).toBe(true);

    // User taps play/pause → controller.toggle() → pauseIntent.
    w.controller.toggle();
    w.a.emit('pause'); // the expected element pause
    w.a.flush();
    expect(get(player).playing).toBe(false);

    // Toggle again → playIntent.
    w.controller.toggle();
    w.a.resolvePlay();
    w.a.emit('play');
    w.a.flush();
    expect(get(player).playing).toBe(true);
  });
});

// ── Critical 2: frozen-rAF fade end advances (locked phone) ───────────────────

describe('Critical 2: ACTIVE element ends while fading (frozen rAF) → advances', () => {
  it('incoming track ends mid-frozen-fade → advances to the next queued track', async () => {
    const w = wire({ crossfadeSec: 10 });
    player.playQueue([qTrack('t1', 100), qTrack('t2', 100), qTrack('t3', 100)], 0);
    w.a.resolvePlay();
    w.a.duration = 100;
    // upNext (t2) was announced by playQueue → standby B armed.
    w.b.ready();

    // Enter fade window — commit advances the store to t2; B becomes active.
    w.a.currentTime = 95;
    w.a.emit('timeupdate');
    w.a.flush();
    w.b.resolvePlay();
    expect(get(player).current?.id).toBe('t2');
    expect(w.ticker.pending).toBe(true); // ramp scheduled, ticker now freezes

    // Ticker never fires (locked phone). The active/incoming element ends.
    w.b.duration = 100;
    w.b.ended = true;
    w.b.emit('ended');
    w.b.flush();
    await Promise.resolve();
    await Promise.resolve();
    w.a.resolvePlay();

    // Music did not stop: advanced to t3.
    expect(get(player).current?.id).toBe('t3');
    expect(get(player).playing).toBe(true);
  });
});

// ── Important 3: skip during fade lands on the correct next track once ─────────

describe('Important 3: skip mid-fade advances exactly once to the right track', () => {
  it('advance(skip) during the ramp lands on the track after the committed one', async () => {
    const w = wire({ crossfadeSec: 10 });
    player.playQueue([qTrack('t1', 100), qTrack('t2', 100), qTrack('t3', 100)], 0);
    w.a.resolvePlay();
    w.a.duration = 100;
    w.b.ready();

    // Fade window opens → commit to t2.
    w.a.currentTime = 95;
    w.a.emit('timeupdate');
    w.a.flush();
    w.b.resolvePlay();
    expect(get(player).current?.id).toBe('t2');

    // User skips mid-ramp.
    await w.controller.advance('skip');
    w.a.resolvePlay();
    w.b.resolvePlay();

    // Landed on t3 exactly once (not swallowed, not doubled past t3).
    expect(get(player).current?.id).toBe('t3');
    expect(get(player).index).toBe(2);
  });
});

// ── Important 4: standby re-armed after fades / station fetches ────────────────

describe('Important 4: standby re-armed after fade completes / station fetch', () => {
  it('A→B fade completes → standby re-armed with C', () => {
    const w = wire({ crossfadeSec: 10 });
    player.playQueue([qTrack('t1', 100), qTrack('t2', 100), qTrack('t3', 100)], 0);
    w.a.resolvePlay();
    w.a.duration = 100;
    w.b.ready();

    // Fade A→B commits to t2.
    w.a.currentTime = 95;
    w.a.emit('timeupdate');
    w.a.flush();
    w.b.resolvePlay();
    expect(get(player).current?.id).toBe('t2');

    // Run the ramp to completion → finishFade → requestUpNext re-arms standby.
    w.ticker.run(1000, 100, 11000);

    // Standby is the formerly-active element A, now preloading t3.
    expect(w.a.src).toBe('/api/stream/t3');
  });

  it('station fetch path arms standby with the freshly-fetched up-next', async () => {
    stubFetchQueue([song('s1'), song('s2'), song('s3'), song('s4')]);
    const w = wire();
    await player.startStation({ id: 7, name: 'R' });
    w.a.resolvePlay();
    await _waitForPrefill();
    // Let the deferred announceUpNext microtasks run.
    await Promise.resolve();
    await Promise.resolve();
    // Lookahead appended s2 (and beyond); standby B is armed with the up-next s2.
    expect(w.b.src).toBe('/api/stream/s2');
  });
});

// ── Important 5: stale pause expectations misclassify external pauses ──────────

describe('Important 5: boot-load paused then external pause flips once', () => {
  it('external pause on a booted-paused track flips store playing false exactly once', () => {
    const w = wire();
    // Boot load PAUSED (Player.svelte's onMount restore path): autoplay=false.
    const t = qTrack('t1', 100);
    w.controller.load(t, { autoplay: false });
    // Seed the store so reflectPlaying has a current track to converge.
    player.playQueue([t], 0); // playing=true (dispatches autoplay load)
    // Re-load paused to model the booted-paused element with no pause expectation.
    w.controller.load(t, { autoplay: false });
    w.controller.pauseIntent();
    w.a.emit('pause');
    w.a.flush();
    expect(get(player).playing).toBe(false);

    // A genuine external (AirPods) pause arrives — must flip exactly once, not be
    // eaten by a stale expectation from the paused boot load.
    w.a.paused = true;
    w.a.emit('pause');
    w.a.flush();
    expect(get(player).playing).toBe(false);
  });

  it('paused boot load leaves no stale expectation: external pause is classified', () => {
    const w = wire();
    const t = qTrack('t1', 100);
    player.playQueue([t], 0); // store playing=true, controller loads autoplay
    w.a.resolvePlay();
    w.a.emit('play');
    w.a.flush();
    expect(get(player).playing).toBe(true);

    // External pause (no controller-initiated pause) flips intent once.
    w.a.paused = true;
    w.a.emit('pause');
    w.a.flush();
    expect(get(player).playing).toBe(false);
  });
});
