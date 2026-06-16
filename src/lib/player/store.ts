import { writable } from 'svelte/store';
import { Queue, type Track } from './queue';
import { dispatchCommand, type StorePort } from './commands';
import { reportDiagnostic } from './diagnostics';

export interface StationRef {
  id: number;
  name: string;
}

export type Vote = 'like' | 'dislike';

export type RepeatMode = 'off' | 'all' | 'one';

export type AdvanceResult =
  | { kind: 'replay' }
  | { kind: 'track'; track: Track }
  | { kind: 'fetch' }
  | { kind: 'stop' };

export interface PlayerState {
  current: Track | null;
  tracks: Track[];
  index: number;
  playing: boolean;
  station: StationRef | null;
  lastVote: Vote | null;
  degraded: boolean;
  repeat: RepeatMode;
  shuffle: boolean;
  /**
   * Non-zero only immediately after a restore: the elapsed seconds the
   * Player should seek to after `loadedmetadata`. Cleared after the first
   * consume by calling `player.consumeRestoredElapsed()`.
   */
  restoredElapsedSec: number;
  /**
   * The track id that was current when `restoredElapsedSec` was captured.
   * The Player MUST only apply the restore-seek when the loading track's id
   * matches this — prevents stale seek from landing on a later (possibly
   * shorter) track and cascading advances.
   * Null when there is no pending restore seek.
   */
  restoredTrackId: string | null;
}

// ── Persistence ────────────────────────────────────────────────────────────────

/** Shape written to / read from storage. */
interface PersistedState {
  tracks: Track[];
  index: number;
  station: StationRef | null;
  repeat: RepeatMode;
  shuffle: boolean;
  elapsedSec: number;
  savedAt: number; // Date.now() ms
}

const STORAGE_KEY = 'playerState.v1';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DEBOUNCE_MS = 2000;

/**
 * Injectable storage interface — defaults to `localStorage` in the browser.
 * Tests inject a stub so they run in Node without touching real storage.
 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

let _storage: StorageLike | null =
  typeof localStorage !== 'undefined' ? localStorage : null;

/** Overridden in tests via `_setStorageForTests`. */
export function _setStorageForTests(s: StorageLike | null) {
  _storage = s;
}

let _debounceTimer: ReturnType<typeof setTimeout> | null = null;
/** Last elapsed position reported by the Player (updated via persistNow). */
let _lastKnownElapsed = 0;

let q = new Queue();
let playing = false;
let station: StationRef | null = null;
let degraded = false;
let repeat: RepeatMode = 'off';
let shuffle = false;
let restoredElapsedSec = 0;
let restoredTrackId: string | null = null;
/**
 * The "context" of the currently-playing queue — an album/playlist/station id
 * (e.g. 'album:123'). Used by the idempotent re-play guard: re-tapping the same
 * album that's already playing must NOT rebuild the queue / reset the position.
 * Null when the queue was started without a context (default, unchanged path).
 */
let currentContext: string | null = null;
/** Snapshot of the current track's subsonic payload fields needed for feedback. */
let currentMeta: { mbid: string | null; artist: string | null; title: string | null; album: string | null; genre: string | null; year: number | null } | null = null;
/** Per-track metadata cache so prev() can restore meta for voted tracks. */
const metaCache = new Map<string, ReturnType<typeof metaOf>>();
/** Per-track vote cache: keyed by track id, stores the current vote for that track
 * within this session. A missing key means the track has no vote. */
const voteCache = new Map<string, Vote>();
/** Re-entrancy guard: prevents concurrent advance/startStation operations. */
let advancing = false;
/**
 * Background lookahead prefill guard: prevents concurrent refill loops.
 * Station lookahead is 2 by design — deeper buffers serve stale taste.
 */
let prefilling = false;
/** Holds the in-flight prefill promise so tests can await it. */
let prefillPromise: Promise<void> | null = null;
/**
 * Epoch counter: incremented each time a new station/queue session starts.
 * Async prefill fetches capture this before awaiting; if it changed while
 * they were suspended, results are discarded (Issue 2: prefill epoch guard).
 */
let stationEpoch = 0;

/**
 * Circuit breaker: timestamps (Date.now()) of the last several automatic
 * advances. If more than RUNAWAY_MAX advances occur within RUNAWAY_WINDOW_MS
 * without the playing element reaching RUNAWAY_MIN_PLAY_MS of playback, the
 * player halts to prevent machine-gunning through the queue (and posting bogus
 * station feedback for tracks the user never heard).
 */
const RUNAWAY_MAX = 3;
const RUNAWAY_WINDOW_MS = 5000;
let _recentAdvanceTimes: number[] = [];
/**
 * Updated by the Player layer (via `reportPlaybackProgress`) whenever the
 * playing element reaches > 1 s of actual playback on the current track.
 * The circuit breaker resets when this is true, preventing false-positive
 * halts on legitimately short tracks.
 */
let _currentTrackHadSustainedPlay = false;

/** Track id whose play we already logged this session (de-dupe the Wrapped log). */
let _loggedPlayId: string | null = null;

/**
 * Log a play to the Wrapped groundwork once a track has had sustained play.
 * Fire-and-forget; de-duped per track id. Source is coarse for now ('station'
 * vs 'library') — the play_events table can carry finer sources later.
 */
function maybeLogPlay(): void {
  const cur = q.current;
  if (!cur || _loggedPlayId === cur.id) return;
  _loggedPlayId = cur.id;
  if (typeof window === 'undefined') return; // browser-only (relative URL)
  try {
    fetch('/api/plays', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ trackId: cur.id, source: station ? 'station' : 'library' })
    }).catch(() => {});
  } catch {
    /* ignore */
  }
}

/**
 * Whether `tracks` is the same ordered set of track ids as the current queue.
 * Used by the idempotent re-play guard so re-tapping an unchanged album/playlist
 * is a no-op instead of a destructive rebuild.
 */
function sameQueue(tracks: Track[]): boolean {
  if (tracks.length !== q.tracks.length) return false;
  for (let i = 0; i < tracks.length; i++) {
    if (tracks[i].id !== q.tracks[i].id) return false;
  }
  return true;
}

/**
 * Context for a playback diagnostic: the play source and current queue index.
 * `source` is the stable context key (album/playlist/station) or 'queue' for an
 * ad-hoc/shuffled queue with no stable context (e.g. the shared-pool shuffle).
 */
export function diagnosticContext(): { source: string; trackId: string | null; positionSec: number; queueIndex: number } {
  return {
    source: station ? `station:${station.id}` : (currentContext ?? 'queue'),
    trackId: q.current?.id ?? null,
    positionSec: Math.max(0, Math.floor(_lastKnownElapsed)),
    queueIndex: q.index
  };
}

function snapshot(): PlayerState {
  const current = q.current;
  const lastVote = current ? (voteCache.get(current.id) ?? null) : null;
  return { current, tracks: [...q.tracks], index: q.index, playing, station, lastVote, degraded, repeat, shuffle, restoredElapsedSec, restoredTrackId };
}

// Run restore BEFORE creating the writable so the initial snapshot already
// reflects saved state. Subscribers that boot on module import therefore see
// the restored current track, not null.
restore();

const { subscribe, set } = writable<PlayerState>(snapshot());

/** Write a debounced persistence snapshot to storage, with the given elapsed seconds. */
function schedulePersist(elapsedSec: number) {
  if (!_storage) return;
  if (_debounceTimer !== null) clearTimeout(_debounceTimer);
  _debounceTimer = setTimeout(() => {
    _debounceTimer = null;
    writePersist(elapsedSec);
    syncServerState(elapsedSec); // throttled server mirror (same cadence)
  }, DEBOUNCE_MS);
}

/** Write the state to storage immediately (used on pagehide / visibilitychange). */
function writePersist(elapsedSec: number) {
  if (!_storage) return;
  // Only persist if there is a current track to restore to.
  if (!q.current) return;
  const data: PersistedState = {
    tracks: [...q.tracks],
    index: q.index,
    station: station ? { ...station } : null,
    repeat,
    shuffle,
    elapsedSec,
    savedAt: Date.now()
  };
  try {
    _storage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Quota exceeded or private browsing — silently ignore.
  }
}

// ── Server-mirrored playback state (F1) ─────────────────────────────────────
//
// Alongside localStorage, mirror the current track + position to the server so a
// DIFFERENT device can offer "continue listening". Fire-and-forget like
// /api/plays; browser-only (relative URL, no window in SSR/tests).

/** Build the POST body for /api/playback/state, or null if nothing to sync. */
function buildServerStateBody(elapsedSec: number): string | null {
  if (!q.current) return null;
  return JSON.stringify({
    trackId: q.current.id,
    positionSec: Math.max(0, Math.floor(elapsedSec)),
    context: currentContext,
    // Persist enough of the queue to restore it on resume.
    queueJson: JSON.stringify({ tracks: [...q.tracks], index: q.index })
  });
}

/** Throttled (debounce-cadence) fire-and-forget sync to the server. */
function syncServerState(elapsedSec: number): void {
  if (typeof window === 'undefined') return; // browser-only
  const body = buildServerStateBody(elapsedSec);
  if (!body) return;
  try {
    fetch('/api/playback/state', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      keepalive: true,
      body
    }).catch(() => {});
  } catch {
    /* ignore */
  }
}

/**
 * Best-effort flush on pagehide / visibility-hidden using sendBeacon (survives
 * the page being torn down where a normal fetch would be cancelled).
 */
function beaconServerState(elapsedSec: number): void {
  if (typeof navigator === 'undefined') return;
  const body = buildServerStateBody(elapsedSec);
  if (!body) return;
  try {
    const blob = new Blob([body], { type: 'application/json' });
    if (typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon('/api/playback/state', blob);
    } else {
      syncServerState(elapsedSec);
    }
  } catch {
    /* ignore */
  }
}

/** Load saved state from storage on module init (browser only, called once). */
function restore() {
  if (!_storage) return;
  let raw: string | null = null;
  try {
    raw = _storage.getItem(STORAGE_KEY);
  } catch {
    return;
  }
  if (!raw) return;
  let data: PersistedState;
  try {
    data = JSON.parse(raw) as PersistedState;
  } catch {
    return; // corrupt JSON — ignore
  }
  // Validate age.
  if (!data.savedAt || Date.now() - data.savedAt > MAX_AGE_MS) return;
  // Validate content.
  if (!Array.isArray(data.tracks) || data.tracks.length === 0) return;
  const idx = typeof data.index === 'number' ? data.index : 0;
  if (idx < 0 || idx >= data.tracks.length) return;

  // Rebuild state — restored as PAUSED (autoplay is gesture-gated).
  q.setQueue(data.tracks, idx);
  station = data.station ?? null;
  repeat = data.repeat ?? 'off';
  shuffle = data.shuffle ?? false;
  playing = false;
  restoredElapsedSec = typeof data.elapsedSec === 'number' ? data.elapsedSec : 0;
  // Capture which track this seek belongs to so the Player can guard against
  // applying it to a wrong (later, possibly shorter) track.
  restoredTrackId = q.current?.id ?? null;
  // Seed the debounced persist path so an idle re-refresh keeps the position.
  _lastKnownElapsed = restoredElapsedSec;
  // voteCache intentionally left empty — votes remain in DB; UI starts unlit.
}

const emit = () => {
  set(snapshot());
  schedulePersist(_lastKnownElapsed);
};

// ── Single-writer command seam ───────────────────────────────────────────────
//
// Intent methods mutate store state, emit, and dispatch exactly one command to
// the PlaybackController (the single writer of the audio elements). Reflections
// flow back the other way through `_reflectPlaying`/the StorePort and may NEVER
// dispatch a command — invariant 2 from the rearchitecture plan. The dev-mode
// guard below makes that structural: a dispatch during a reflection throws.

const DEV = import.meta.env?.DEV ?? false;
/** Set while applying an element reflection; dispatching here is a bug. */
let _reflecting = false;

/** Whether the upcoming track may be crossfaded into (vs preload + hard-cut). */
function crossfadeEligible(): boolean {
  // repeat-one (non-station) replays the same track; never fade into "next".
  return !(repeat === 'one' && !station);
}

/** The track the controller should arm as standby (queue position index+1). */
function upNextTrack(): Track | null {
  return q.index >= 0 ? (q.tracks[q.index + 1] ?? null) : null;
}

/**
 * Dispatch a command to the controller. Dev-mode guard: dispatching while a
 * reflection is being applied is the loop-class bug — fail loudly here instead
 * of oscillating in production.
 */
function dispatch(cmd: Parameters<typeof dispatchCommand>[0]): void {
  if (DEV && _reflecting) {
    throw new Error(
      `[player] command dispatched during a reflection (${cmd.type}) — this is the ` +
      `loop-class invariant violation (reflections must never command).`
    );
  }
  dispatchCommand(cmd);
}

/** Announce the current up-next track so the controller can arm standby. */
function announceUpNext(): void {
  dispatch({ type: 'upNext', track: upNextTrack(), crossfadeEligible: crossfadeEligible() });
}

/**
 * Announce up-next on a microtask. Used after a controller-driven advance
 * (peekAdvance / fetchNext): the controller is mid-swap when it calls the port,
 * so a synchronous re-arm would clobber the standby it is swapping in. Deferring
 * one microtask lets the controller's slot swap (and fade-mode flag) settle
 * first; syncUpNext then no-ops if a fade is still in flight.
 */
function announceUpNextSoon(): void {
  queueMicrotask(() => announceUpNext());
}

/** Dispatch a load for the current track (autoplay = current `playing` intent). */
function dispatchLoadCurrent(opts: { resumeAtSec?: number; expectId?: string } = {}): void {
  const cur = q.current;
  if (!cur) return;
  dispatch({ type: 'load', track: cur, autoplay: playing, ...opts });
  announceUpNext();
}

/**
 * Reflect authoritative element play/pause state back into the store. Mutate +
 * emit ONLY — structurally cannot dispatch a command (the dev-mode guard throws
 * if it tries). This is the bottom edge of the one-way data flow.
 */
export function _reflectPlaying(p: boolean): void {
  if (playing === p) return;
  _reflecting = true;
  try {
    playing = p;
    emit();
  } finally {
    _reflecting = false;
  }
}

/**
 * Build the StorePort the controller consumes. Wires the controller's callbacks
 * to store internals while keeping the data-flow direction explicit/auditable.
 */
export function createStorePort(): StorePort {
  return {
    peekAdvance: (reason) => peekAdvance(reason),
    fetchNext: () => player.fetchNext(),
    reflectPlaying: (p) => _reflectPlaying(p),
    reportProgress: () => { _currentTrackHadSustainedPlay = true; maybeLogPlay(); },
    requestUpNext: () => announceUpNext(),
    consumeRestore: () => {
      restoredElapsedSec = 0;
      restoredTrackId = null;
      emit();
    },
    persistNow: (elapsedSec) => persistNow(elapsedSec)
  };
}

/**
 * Called by the Player on pagehide / visibilitychange:hidden to flush the
 * current playback position to storage immediately (no debounce).
 * Also updates the last-known elapsed so subsequent debounced writes are accurate.
 */
export function persistNow(elapsedSec: number) {
  _lastKnownElapsed = elapsedSec;
  if (_debounceTimer !== null) { clearTimeout(_debounceTimer); _debounceTimer = null; }
  writePersist(elapsedSec);
  // Page is likely going away — beacon the server mirror so it survives teardown.
  beaconServerState(elapsedSec);
}

/** Map a Subsonic song payload to a player Track. */
export function toTrack(s: any): Track {
  return {
    id: s.id,
    title: s.title ?? 'Unknown',
    artist: s.artist ?? 'Unknown artist',
    album: s.album ?? '',
    durationSec: s.duration ?? 0,
    coverArtId: s.coverArt ?? s.id,
    suffix: s.suffix
  };
}

function metaOf(s: any) {
  return {
    mbid: s.musicBrainzId ?? null,
    artist: s.artist ?? null,
    title: s.title ?? null,
    album: s.album ?? null,
    genre: s.genre ?? null,
    year: s.year ?? null
  };
}

async function postFeedback(action: Vote | 'skip' | 'completed') {
  if (!station || !q.current) return;
  await fetch(`/api/stations/${station.id}/feedback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ trackId: q.current.id, action, ...(currentMeta ?? {}) })
  }).catch(() => {});
}

async function deleteFeedback(trackId: string, action: Vote) {
  if (!station) return;
  await fetch(`/api/stations/${station.id}/feedback`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ trackId, action })
  }).catch(() => {});
}

async function fetchStationTrack(): Promise<boolean> {
  if (!station) return false;
  const res = await fetch(`/api/stations/${station.id}/next`).catch(() => null);
  if (res?.ok) {
    const song = await res.json();
    degraded = false;
    // Trim history when the played segment grows too large to prevent unbounded memory use.
    if (q.index > 100) {
      q.setQueue([...q.tracks].slice(q.index - 50), 50);
    }
    q.append(toTrack(song));
    if (q.next()) {
      const meta = metaOf(song);
      currentMeta = meta;
      metaCache.set(song.id, meta);
      return true;
    }
    return false;
  }
  // Fall back to random track on engine failure.
  const randRes = await fetch('/api/library/random').catch(() => null);
  if (!randRes?.ok) {
    // Neither the station engine nor the random fallback returned a track — the
    // queue can't advance and playback will stop. Capture it (this is the
    // station-mode analogue of a stall, often a suspended/locked-page fetch).
    reportDiagnostic('fetch_fail', { ...diagnosticContext(), detail: 'station_next+random failed' });
    return false;
  }
  const song = await randRes.json();
  if (!song?.id) return false;
  degraded = true;
  if (q.index > 100) {
    q.setQueue([...q.tracks].slice(q.index - 50), 50);
  }
  q.append(toTrack(song));
  if (q.next()) {
    const meta = metaOf(song);
    currentMeta = meta;
    metaCache.set(song.id, meta);
    return true;
  }
  return false;
}

/**
 * Background lookahead: fetch station tracks until the queue holds at least
 * LOOKAHEAD tracks ahead of the current index. Runs sequentially (one fetch
 * at a time) and stops immediately when station mode exits.
 *
 * Lookahead depth is 2 by design — deeper buffers serve stale taste because
 * the recommendation engine learns from play/vote events in real time.
 */
const LOOKAHEAD = 2;

async function prefillStation(): Promise<void> {
  if (prefilling || !station) return;
  prefilling = true;
  const epoch = stationEpoch; // Issue 2: capture epoch before any await
  try {
    while (station) {
      if (stationEpoch !== epoch) break; // station changed — discard results, stop loop
      const ahead = q.tracks.length - 1 - q.index;
      if (ahead >= LOOKAHEAD) break;
      const ok = await fetchStationTrackSilent(epoch);
      if (!ok) break; // degraded or network error — stop prefilling quietly
      if (stationEpoch !== epoch) break; // epoch changed while awaiting — stop
    }
  } finally {
    // Only clear prefilling if we still own this epoch (new station may have reset it already).
    if (stationEpoch === epoch) {
      prefilling = false;
    }
    prefillPromise = null;
  }
  // Emit once after all lookahead fetches so Player can update the preload src.
  if (stationEpoch === epoch) {
    emit();
    // Lookahead just appended the up-next track(s) — arm the controller's
    // standby so crossfade/preload works on the freshly-buffered next track.
    announceUpNext();
  }
}

function triggerPrefill(): void {
  if (!station) return;
  prefillPromise = prefillStation();
}

/**
 * Like fetchStationTrack but does NOT call q.next() or update currentMeta/playing.
 * Used purely to append upcoming tracks to the queue for lookahead.
 * Accepts the caller's epoch so it can discard results that arrived after a
 * station switch (Issue 2: prefill epoch guard).
 */
async function fetchStationTrackSilent(epoch: number): Promise<boolean> {
  if (!station) return false;
  const res = await fetch(`/api/stations/${station.id}/next`).catch(() => null);
  // Issue 2: discard if epoch changed while we were waiting for the network.
  if (stationEpoch !== epoch) return false;
  if (res?.ok) {
    const song = await res.json();
    // Trim history — lookahead tracks (after index) are preserved because
    // setQueue keeps tracks from (index-50) onwards, which includes all ahead.
    if (q.index > 100) {
      q.setQueue([...q.tracks].slice(q.index - 50), 50);
    }
    q.append(toTrack(song));
    const meta = metaOf(song);
    metaCache.set(song.id, meta);
    return true;
  }
  return false;
}

/**
 * Fisher-Yates in-place shuffle of `arr` from index `start` to end (inclusive).
 * Only shuffles the slice starting at `start`; elements before `start` are untouched.
 */
function fisherYates(arr: Track[], start: number): void {
  for (let i = arr.length - 1; i > start; i--) {
    const j = start + Math.floor(Math.random() * (i - start + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
}

/**
 * Shuffle the upcoming portion of the queue (after the current index) in place.
 * The current track stays put; only tracks at index+1 and beyond are permuted.
 */
function shuffleUpcoming(): void {
  const tracks = [...q.tracks] as Track[];
  const start = q.index + 1;
  if (start >= tracks.length) return;
  fisherYates(tracks, start);
  q.setQueue(tracks, q.index);
}

/**
 * The ONE advance pipeline (de-duplicated): `peekAdvance` is the single source
 * of advance policy + circuit breaker, and `fetchNext` resolves the station
 * 'fetch' result. `trackEnded()`/`next()` are thin wrappers over this; the old
 * duplicate `advance()` (with its own copy of the breaker) was removed in the
 * PR-1 cutover so exactly one circuit breaker remains (in `peekAdvance`).
 *
 * Standalone (no controller attached): drives the queue end-to-end so the
 * node tests stay green. With a controller attached, the controller owns the
 * audio elements and calls `peekAdvance`/`fetchNext` directly via the port —
 * this method is then only the public façade for any direct API callers.
 */
async function runAdvance(reason: 'skip' | 'completed') {
  const result = peekAdvance(reason);
  if (result.kind === 'fetch') {
    await player.fetchNext();
  }
}

/**
 * Synchronous advance bookkeeping for the imperative Player path.
 * Performs the same state transitions as advance() but:
 * - Does NOT await anything — station feedback is fire-and-forget
 * - Returns what the Player should do next (AdvanceResult)
 * - Does NOT call q.next() for station 'fetch' case — the Player calls fetchNext()
 *
 * Called from: handleEnded, userNext (skip), Media Session handlers.
 * For 'completed', also enforces the circuit breaker.
 */
export function peekAdvance(reason: 'skip' | 'completed'): AdvanceResult {
  // Circuit breaker: halt if too many automatic advances fire without sustained play.
  if (reason === 'completed') {
    const now = Date.now();
    _recentAdvanceTimes = _recentAdvanceTimes.filter(t => now - t < RUNAWAY_WINDOW_MS);
    if (!_currentTrackHadSustainedPlay) {
      _recentAdvanceTimes.push(now);
      if (_recentAdvanceTimes.length >= RUNAWAY_MAX) {
        console.warn(
          `[player] circuit breaker: ${_recentAdvanceTimes.length} automatic advances in ` +
          `${RUNAWAY_WINDOW_MS / 1000}s without sustained playback — halting to prevent cascade.`
        );
        reportDiagnostic('breaker', { ...diagnosticContext(), detail: `${_recentAdvanceTimes.length} advances/${RUNAWAY_WINDOW_MS / 1000}s` });
        playing = false;
        _recentAdvanceTimes = [];
        emit();
        return { kind: 'stop' };
      }
    } else {
      _recentAdvanceTimes = [];
    }
    _currentTrackHadSustainedPlay = false;
  }

  // Fire-and-forget feedback (don't block on network).
  const currentId = q.current?.id;
  if (station && currentId && !voteCache.has(currentId)) {
    void postFeedback(reason).catch(() => {});
  }

  // repeat 'one' on natural end (non-station): Player seeks to 0 and replays.
  if (!station && repeat === 'one' && reason === 'completed') {
    return { kind: 'replay' };
  }

  // Try advancing in the queue.
  if (q.next()) {
    playing = true;
    currentMeta = q.current ? (metaCache.get(q.current.id) ?? null) : null;
    emit();
    // Top up lookahead after advancing (fire-and-forget).
    if (station) triggerPrefill();
    // Re-arm the controller's standby for the new up-next (deferred: the
    // controller is mid-swap when it calls us).
    announceUpNextSoon();
    return { kind: 'track', track: q.current! };
  }

  // Station mode: need to fetch the next track.
  if (station) {
    return { kind: 'fetch' };
  }

  // repeat-all wrap.
  if (repeat === 'all' && q.tracks.length > 0) {
    q.setQueue([...q.tracks], 0);
    playing = true;
    currentMeta = q.current ? (metaCache.get(q.current.id) ?? null) : null;
    emit();
    announceUpNextSoon();
    return { kind: 'track', track: q.current! };
  }

  // End of queue, no repeat.
  playing = false;
  emit();
  return { kind: 'stop' };
}

export const player = {
  subscribe,

  playQueue(tracks: Track[], startIndex = 0, context: string | null = null) {
    // Idempotent re-play guard: if the SAME context is already active with the
    // SAME queue, re-tapping play must not rebuild/reset — just ensure playback
    // resumes (preserving the current position). Default (no context) unchanged.
    if (context != null && context === currentContext && sameQueue(tracks)) {
      if (!playing) { playing = true; emit(); dispatch({ type: 'setPlaying', value: true }); }
      return;
    }
    station = null;
    currentContext = context;
    currentMeta = null;
    stationEpoch++; // Issue 2: invalidate any in-flight prefill
    prefilling = false; // allow a fresh prefill if needed
    // Issue 7: clear per-station caches so stale votes/meta don't leak
    voteCache.clear();
    metaCache.clear();
    q.setQueue(tracks, startIndex);
    // If shuffle is on, permute the upcoming tracks immediately.
    if (shuffle) shuffleUpcoming();
    playing = true;
    // New session: reset circuit breaker state.
    _recentAdvanceTimes = [];
    _currentTrackHadSustainedPlay = false;
    emit();
    dispatchLoadCurrent();
  },

  /**
   * Resume server-mirrored playback (the "continue listening" prompt). Loads the
   * given track (and optional full queue) PAUSED at `positionSec`, reusing the
   * same restore-seek path the boot restore uses — the Player seeks on
   * loadedmetadata and starts playing from there once the user hits play.
   */
  resumeFromServer(track: Track, positionSec: number, queue?: { tracks: Track[]; index: number } | null) {
    station = null;
    currentContext = null;
    currentMeta = null;
    stationEpoch++;
    prefilling = false;
    voteCache.clear();
    metaCache.clear();
    if (queue && Array.isArray(queue.tracks) && queue.tracks.length > 0) {
      const idx = typeof queue.index === 'number' && queue.index >= 0 && queue.index < queue.tracks.length
        ? queue.index
        : 0;
      q.setQueue(queue.tracks, idx);
    } else {
      q.setQueue([track], 0);
    }
    playing = false; // restored paused; autoplay is gesture-gated
    restoredElapsedSec = positionSec > 0 ? positionSec : 0;
    restoredTrackId = q.current?.id ?? null;
    _lastKnownElapsed = restoredElapsedSec;
    _recentAdvanceTimes = [];
    _currentTrackHadSustainedPlay = false;
    emit();
    dispatchLoadCurrent({ resumeAtSec: restoredElapsedSec || undefined, expectId: restoredTrackId ?? undefined });
  },

  async startStation(s: StationRef) {
    if (advancing) return;
    // Idempotent re-play guard: re-tapping the station that's already playing
    // must not restart it — just ensure it's playing.
    if (station?.id === s.id && q.current) {
      if (!playing) { playing = true; emit(); dispatch({ type: 'setPlaying', value: true }); }
      return;
    }
    advancing = true;
    try {
      station = s;
      currentContext = `station:${s.id}`;
      degraded = false;
      stationEpoch++; // Issue 2: invalidate any in-flight prefill for prior station
      prefilling = false; // allow a fresh prefill for the new station
      // Issue 7: clear per-station caches so stale votes/meta don't leak
      voteCache.clear();
      metaCache.clear();
      q.setQueue([], 0);
      // New session: reset circuit breaker state.
      _recentAdvanceTimes = [];
      _currentTrackHadSustainedPlay = false;
      const ok = await fetchStationTrack();
      playing = ok;
      emit();
      // After the first fetch resolves, load the current track into the controller.
      if (ok) dispatchLoadCurrent();
    } finally {
      advancing = false;
    }
    // Fill lookahead buffer after the first track is playing (fire-and-forget).
    if (station) triggerPrefill();
  },

  async vote(v: Vote): Promise<AdvanceResult | null> {
    if (!station || !q.current || advancing) return null;
    advancing = true;
    try {
      const id = q.current.id;
      if (voteCache.get(id) === v) {
        // Toggling off: retract the vote
        voteCache.delete(id);
        await deleteFeedback(id, v);
        emit();
        return null;
      } else {
        // New vote (or switching from other vote direction)
        const prev = voteCache.get(id);
        if (prev !== undefined) {
          // Retract the opposite vote before casting the new one
          await deleteFeedback(id, prev);
        }
        voteCache.set(id, v);
        await postFeedback(v);
        if (v === 'dislike') {
          let result = peekAdvance('skip'); // peekAdvance won't re-report: voteCache has entry
          // If station has no buffered next track, fetch it now and resolve to 'track'.
          if (result.kind === 'fetch') {
            const ok = await fetchStationTrack();
            if (ok && q.current) {
              playing = true;
              emit();
              if (station) triggerPrefill();
              result = { kind: 'track', track: q.current };
            } else {
              playing = false;
              emit();
              result = { kind: 'stop' };
            }
          }
          // Dislike-skip is a gesture, not a controller-driven advance: drive the
          // controller to the resolved track via a single load command.
          if (result.kind === 'track') dispatchLoadCurrent();
          return result;
        } else {
          emit();
          return null;
        }
      }
    } finally {
      advancing = false;
    }
  },

  /** Natural end of track (audio 'ended'). Thin wrapper over the one pipeline. */
  async trackEnded() {
    if (advancing) return;
    advancing = true;
    try {
      await runAdvance('completed');
    } finally {
      advancing = false;
    }
  },

  /** User-initiated skip (next button / lock screen). Thin wrapper. */
  async next() {
    if (advancing) return;
    advancing = true;
    try {
      await runAdvance('skip');
    } finally {
      advancing = false;
    }
  },

  prev() {
    const moved = q.prev();
    if (moved) {
      playing = true;
      currentMeta = q.current ? (metaCache.get(q.current.id) ?? null) : null;
    }
    emit();
    if (moved) dispatchLoadCurrent();
  },

  addNext(track: Track) { q.addNext(track); emit(); announceUpNext(); },
  append(track: Track) { q.append(track); emit(); announceUpNext(); },
  setPlaying(p: boolean) { playing = p; emit(); dispatch({ type: 'setPlaying', value: p }); },

  /** Set repeat mode directly. Station advance logic ignores repeat, but state is stored. */
  setRepeat(mode: RepeatMode) { repeat = mode; emit(); },

  /** Cycle repeat: off → all → one → off. Convenient for a single-button UI. */
  cycleRepeat() {
    if (repeat === 'off') repeat = 'all';
    else if (repeat === 'all') repeat = 'one';
    else repeat = 'off';
    emit();
  },

  /**
   * Start shuffle-play in a single emit: sets shuffle ON, loads the queue with a
   * randomly-chosen start track, Fisher-Yates-shuffles the rest, and begins playing.
   * Replaces the toggle-then-play workaround on album / playlist pages.
   */
  playQueueShuffled(tracks: Track[]) {
    if (!tracks.length) return;
    station = null;
    currentContext = null; // shuffle is a fresh randomised session, no stable context
    currentMeta = null;
    stationEpoch++;
    prefilling = false;
    voteCache.clear();
    metaCache.clear();
    const startIndex = Math.floor(Math.random() * tracks.length);
    q.setQueue(tracks, startIndex);
    shuffle = true;
    shuffleUpcoming();
    playing = true;
    // New session: reset circuit breaker state.
    _recentAdvanceTimes = [];
    _currentTrackHadSustainedPlay = false;
    emit();
    dispatchLoadCurrent();
  },

  /**
   * Toggle shuffle on/off.
   * ON: shuffles the remaining upcoming tracks in place (current stays put).
   * OFF: no-op order-wise — un-shuffle restoration is not supported (Spotify-like).
   *      The original order is not preserved; toggling off simply stops future shuffling.
   */
  toggleShuffle() {
    shuffle = !shuffle;
    if (shuffle && !station) shuffleUpcoming();
    emit();
    // Upcoming order may have changed — re-arm the controller's standby.
    announceUpNext();
  },

  /**
   * Consume the restored elapsed seconds after the Player has seeked to it.
   * Clears the value so subsequent state emissions don't re-seek.
   */
  consumeRestoredElapsed() {
    restoredElapsedSec = 0;
    restoredTrackId = null;
    emit();
  },

  /**
   * Jump directly to a track by absolute queue index.
   * Guards: index must be within [0, tracks.length-1].
   * Player.svelte calls cancelFade() before invoking this (same user-action
   * discipline as next/prev). Sets playing = true.
   */
  jumpTo(index: number) {
    if (index < 0 || index >= q.tracks.length) return;
    q.setQueue([...q.tracks], index);
    playing = true;
    currentMeta = q.current ? (metaCache.get(q.current.id) ?? null) : null;
    if (station) triggerPrefill();
    emit();
    dispatchLoadCurrent();
  },

  /**
   * Remove a track from the queue by absolute index.
   * Guards: only upcoming tracks (index > current index) are removable.
   * Removing the current or previous tracks is disallowed.
   */
  removeAt(index: number) {
    if (index <= q.index || index >= q.tracks.length) return;
    const newTracks = [...q.tracks];
    newTracks.splice(index, 1);
    q.setQueue(newTracks, q.index);
    if (station) triggerPrefill();
    emit();
    // The up-next track may have changed (removed the armed one) — re-arm standby.
    announceUpNext();
  },

  /**
   * Called by the Player each time the current track has been playing for
   * more than 1 second. Resets the circuit-breaker "sustained play" flag so
   * that a natural advance after genuine listening is never mistaken for a
   * cascade. The Player calls this on the first `timeupdate` where
   * `currentTime > 1`.
   */
  reportPlaybackProgress() {
    _currentTrackHadSustainedPlay = true;
  },

  /**
   * Fetch the next station track and advance the queue to it.
   * Called by the Player after peekAdvance returns { kind: 'fetch' }.
   * Returns the new current Track, or null if the fetch failed (playing=false on failure).
   */
  async fetchNext(): Promise<Track | null> {
    const ok = await fetchStationTrack();
    if (ok && q.current) {
      playing = true;
      emit();
      if (station) triggerPrefill();
      // The station just fetched the current track; arm the controller's standby
      // for whatever now follows so the next crossfade window has a target.
      announceUpNextSoon();
      return q.current;
    }
    playing = false;
    emit();
    return null;
  }
};

/** Test hook: reset module state between cases. */
export function _resetForTests() {
  q = new Queue();
  playing = false;
  station = null;
  degraded = false;
  currentMeta = null;
  metaCache.clear();
  voteCache.clear();
  advancing = false;
  prefilling = false;
  prefillPromise = null;
  stationEpoch = 0;
  repeat = 'off';
  shuffle = false;
  restoredElapsedSec = 0;
  restoredTrackId = null;
  currentContext = null;
  _lastKnownElapsed = 0;
  _recentAdvanceTimes = [];
  _currentTrackHadSustainedPlay = false;
  _loggedPlayId = null;
  if (_debounceTimer !== null) { clearTimeout(_debounceTimer); _debounceTimer = null; }
  // Clear injected test storage
  if (_storage) {
    try { _storage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  }
  emit();
}

/** Test hook: await the in-flight lookahead prefill (if any) so tests can assert queue length. */
export async function _waitForPrefill(): Promise<void> {
  if (prefillPromise) await prefillPromise;
}

/**
 * Test hook: re-run `restore()` so tests can simulate a page reload after
 * writing to the injected storage stub.
 */
export function _restoreForTests() {
  restore();
  emit();
}
