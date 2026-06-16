/**
 * Player command channel — the ONE-WAY seam from the store (intent layer) to the
 * PlaybackController (element owner).
 *
 * Invariant 2 ("reflections never command") is enforced structurally here: the
 * store dispatches commands through `dispatchCommand`, the controller reflects
 * element state back through the StorePort. The two directions never cross.
 *
 * This module is plain TypeScript — no Svelte, no `Audio`, no `navigator`. It is
 * safe to import from node-testable code and from SSR contexts.
 */

import type { Track } from './queue';
import type { AdvanceResult } from './store';

// ── Commands (store → controller, sync, fire-and-forget) ────────────────────

/**
 * Load a track into the active element.
 * - `autoplay`: whether to call play() after setting the source.
 * - `resumeAtSec`: optional restore-seek target; applied once on loadedmetadata
 *   when `expectId` matches the loading track (guards stale-seek cascades).
 * - `expectId`: the track id this load is for; the controller's restore-seek
 *   guard requires it to match before applying `resumeAtSec`.
 */
export interface LoadCommand {
  type: 'load';
  track: Track;
  autoplay: boolean;
  resumeAtSec?: number;
  expectId?: string;
}

/** Optimistic play/pause intent set by the store; the controller converges it. */
export interface SetPlayingCommand {
  type: 'setPlaying';
  value: boolean;
}

/**
 * Announce the upcoming track so the controller can arm the standby slot.
 * - `track: null` clears the armed standby (e.g. queue end, removeAt of armed).
 * - `crossfadeEligible`: whether this up-next may be faded into (false ⇒ preload
 *   only, hard-cut on advance).
 */
export interface UpNextCommand {
  type: 'upNext';
  track: Track | null;
  crossfadeEligible: boolean;
}

export type PlayerCommand = LoadCommand | SetPlayingCommand | UpNextCommand;

// ── StorePort (controller → store, the only callbacks the controller may make) ──

/**
 * The narrow interface the controller is allowed to call on the store. Keeping
 * it explicit (rather than handing the controller the whole store) is what makes
 * the data-flow direction auditable and keeps the controller node-testable
 * against a fake.
 */
export interface StorePort {
  /**
   * Advance policy + circuit breaker. Synchronous; returns what the controller
   * should do with the elements. (`fetch` ⇒ call `fetchNext`.)
   */
  peekAdvance(reason: 'skip' | 'completed'): AdvanceResult;

  /** Fetch + append + advance to the next station track. Null on failure. */
  fetchNext(): Promise<Track | null>;

  /**
   * Reflect authoritative element play/pause state back into the store.
   * Mutate + emit only — structurally cannot dispatch a command (invariant 2).
   */
  reflectPlaying(playing: boolean): void;

  /** Report that the current track reached sustained playback (resets breaker). */
  reportProgress(): void;

  /**
   * Ask the store to recompute the current up-next track and (synchronously)
   * dispatch the `upNext` command so the controller re-arms its standby slot.
   * Called by the controller after a fade settles (finishFade/abandonFade),
   * where the mid-fade re-arm was dropped. Mutate-free on the store; it only
   * recomputes + dispatches.
   */
  requestUpNext(): void;

  /**
   * Consume the one-shot restore-seek payload after the controller has applied
   * (or discarded) it. Idempotent.
   */
  consumeRestore(): void;

  /** Flush the current playback position to storage immediately (no debounce). */
  persistNow(elapsedSec: number): void;
}

// ── Command sink (set by the controller at mount; no-op until then) ─────────

let _sink: ((cmd: PlayerCommand) => void) | null = null;

/**
 * Register the controller's command handler. Called once when the controller
 * mounts. Passing `null` detaches (e.g. on destroy) so the store reverts to
 * standalone behavior — existing node tests run with no sink and stay green.
 */
export function setCommandSink(sink: ((cmd: PlayerCommand) => void) | null): void {
  _sink = sink;
}

/**
 * Dispatch a command to the controller. Synchronous. No-op (silently dropped)
 * when no sink is registered — this is what lets the store behave standalone in
 * tests and during SSR.
 */
export function dispatchCommand(cmd: PlayerCommand): void {
  if (_sink) _sink(cmd);
}
