/**
 * Time formatting helpers for the player UI. Extracted from Player.svelte so the
 * non-finite/negative guards are unit-testable without a DOM.
 */

/**
 * Format a number of seconds as `m:ss`. Non-finite (NaN/Infinity) or negative
 * inputs — which the browser routinely produces from `el.duration`/`currentTime`
 * before `loadedmetadata` — collapse to `0:00` rather than leaking `NaN:NaN` to
 * the UI.
 */
export function fmt(s: number): string {
  if (!Number.isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

/**
 * Resolve a usable duration from the live element value and a metadata fallback.
 * Uses `Number.isFinite` (NOT truthiness/`??`) so a non-finite `el.duration`
 * (pre-loadedmetadata) or a non-finite metadata `durationSec` can never leak to
 * the UI seek `max`, the labels, or the Media Session position state. Falls back
 * to 0 when neither is a finite positive number.
 */
export function resolveDuration(
  elementDuration: number | undefined,
  metaDurationSec: number | undefined
): number {
  if (typeof elementDuration === 'number' && Number.isFinite(elementDuration) && elementDuration > 0) {
    return elementDuration;
  }
  if (typeof metaDurationSec === 'number' && Number.isFinite(metaDurationSec) && metaDurationSec > 0) {
    return metaDurationSec;
  }
  return 0;
}
