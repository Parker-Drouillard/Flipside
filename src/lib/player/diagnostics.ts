/**
 * Client-side playback diagnostics: fire-and-forget, anomaly-only telemetry.
 *
 * The player calls `reportDiagnostic` when something goes wrong (a stall, a
 * rejected play(), the circuit breaker tripping, a station fetch failing). We
 * beacon a small row to the server tagged with `document.visibilityState` — the
 * crucial signal for "playback pauses while the device is locked" class bugs we
 * can't reproduce. Browser-only; throttled + deduped so a misbehaving session
 * can't flood the endpoint.
 */

export type DiagEvent = 'stall' | 'stall_recovered' | 'play_rejected' | 'breaker' | 'fetch_fail';

export interface DiagContext {
  source?: string | null;
  trackId?: string | null;
  positionSec?: number | null;
  queueIndex?: number | null;
  detail?: string | null;
}

// Dedupe identical (event+track) within this window, and cap total volume.
const DEDUPE_MS = 10_000;
const MAX_PER_WINDOW = 20;
const RATE_WINDOW_MS = 60_000;

const _lastSent = new Map<string, number>();
let _windowStart = 0;
let _windowCount = 0;

/** Injectable clock + sender so tests run without real time/network. */
export interface DiagDeps {
  now: () => number;
  send: (body: string) => void;
}

function defaultSend(body: string): void {
  try {
    const blob = new Blob([body], { type: 'application/json' });
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon('/api/playback/diagnostics', blob);
    } else if (typeof fetch === 'function') {
      fetch('/api/playback/diagnostics', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        keepalive: true,
        body
      }).catch(() => {});
    }
  } catch {
    /* ignore */
  }
}

let _deps: DiagDeps = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  send: defaultSend
};

/** Test seam. */
export function _setDiagDepsForTests(deps: Partial<DiagDeps> | null): void {
  if (!deps) {
    _deps = {
      now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
      send: defaultSend
    };
    _lastSent.clear();
    _windowStart = 0;
    _windowCount = 0;
    return;
  }
  _deps = { ..._deps, ...deps };
}

/**
 * Record a playback anomaly. No-op on the server. Returns true if a beacon was
 * actually sent (false if it was deduped/rate-limited) — handy for tests.
 */
export function reportDiagnostic(event: DiagEvent, ctx: DiagContext = {}): boolean {
  // Browser-only: needs a relative URL + document.visibilityState.
  if (typeof document === 'undefined') return false;

  const now = _deps.now();

  // Dedupe identical event+track bursts (e.g. repeated `stalled` events).
  const key = `${event}:${ctx.trackId ?? ''}`;
  const last = _lastSent.get(key);
  if (last !== undefined && now - last < DEDUPE_MS) return false;

  // Cap total volume per rolling window.
  if (now - _windowStart > RATE_WINDOW_MS) {
    _windowStart = now;
    _windowCount = 0;
  }
  if (_windowCount >= MAX_PER_WINDOW) return false;

  _lastSent.set(key, now);
  _windowCount++;

  const body = JSON.stringify({
    event,
    visibility: document.visibilityState,
    source: ctx.source ?? null,
    trackId: ctx.trackId ?? null,
    positionSec: ctx.positionSec ?? null,
    queueIndex: ctx.queueIndex ?? null,
    detail: ctx.detail ?? null
  });
  _deps.send(body);
  return true;
}
