<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { player, toTrack } from './store';
  import type { Track } from './queue';

  // "Continue listening" prompt (F2). On app load we fetch the server-mirrored
  // playback state; if it's from a DIFFERENT device and meaningfully NEWER than
  // what this device has locally, we offer to resume it. Kept deliberately
  // un-annoying: only shown when it's genuinely a different/ahead session.

  interface ServerState {
    trackId: string;
    positionSec: number;
    queueJson: string | null;
    context: string | null;
    device: string | null;
    deviceLabel: string;
    updatedAt: string;
  }

  let prompt = $state<{ title: string; positionSec: number; deviceLabel: string; track: Track; queue: { tracks: Track[]; index: number } | null } | null>(null);

  function parseUtc(s: string): number {
    return Date.parse(s.replace(' ', 'T') + 'Z');
  }

  /** Read the local persisted state savedAt/trackId without depending on store internals. */
  function readLocal(): { trackId: string | null; savedAt: number } {
    try {
      const raw = localStorage.getItem('playerState.v1');
      if (!raw) return { trackId: null, savedAt: 0 };
      const data = JSON.parse(raw);
      const tracks = Array.isArray(data.tracks) ? data.tracks : [];
      const idx = typeof data.index === 'number' ? data.index : 0;
      return {
        trackId: tracks[idx]?.id ?? null,
        savedAt: typeof data.savedAt === 'number' ? data.savedAt : 0
      };
    } catch {
      return { trackId: null, savedAt: 0 };
    }
  }

  function fmt(sec: number): string {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  onMount(async () => {
    let server: ServerState | null = null;
    try {
      const res = await fetch('/api/playback/state');
      if (!res.ok) return;
      server = await res.json();
    } catch {
      return;
    }
    if (!server || !server.trackId) return;

    const local = readLocal();
    const serverAt = parseUtc(server.updatedAt);

    // Only prompt when meaningfully different from what's already here:
    //  - a different track than the local one, OR
    //  - the same track but the server is >5s further along AND newer.
    const differentTrack = server.trackId !== local.trackId;
    const meaningfulPosition = server.positionSec > 5;
    const serverNewer = !Number.isFinite(serverAt) ? true : serverAt > local.savedAt;
    if (!serverNewer) return;
    if (!differentTrack && !meaningfulPosition) return;

    // Resolve display title + a Track to resume. Prefer the queue payload (which
    // carries titles); else fetch the single song.
    let queue: { tracks: Track[]; index: number } | null = null;
    let track: Track | null = null;
    let title = 'your last track';
    if (server.queueJson) {
      try {
        const q = JSON.parse(server.queueJson);
        if (Array.isArray(q.tracks) && q.tracks.length) {
          queue = { tracks: q.tracks as Track[], index: typeof q.index === 'number' ? q.index : 0 };
          track = queue.tracks[queue.index] ?? queue.tracks[0];
          if (track) title = track.title;
        }
      } catch {
        /* ignore malformed queue */
      }
    }
    if (!track) {
      // No queue payload — build a minimal Track from the id. The stream route
      // and cover art resolve by id, so single-track resume still works; the
      // title is generic ("your last track") until metadata loads.
      track = toTrack({ id: server.trackId, title });
    }

    prompt = {
      title,
      positionSec: server.positionSec,
      deviceLabel: server.deviceLabel,
      track,
      queue
    };
  });

  function resume() {
    if (!prompt) return;
    player.resumeFromServer(prompt.track, prompt.positionSec, prompt.queue);
    prompt = null;
  }

  function dismiss() {
    prompt = null;
  }

  // ── Title marquee: scroll the title only when it overflows the card ────────
  let scrollEl = $state<HTMLElement>();
  let innerEl = $state<HTMLElement>();
  let overflowing = $state(false);
  let scrollDist = $state(0);
  let scrollDur = $state(8);
  $effect(() => {
    // Re-measure whenever the title changes and the elements are mounted.
    if (!prompt?.title || !scrollEl || !innerEl) { overflowing = false; return; }
    const d = innerEl.scrollWidth - scrollEl.clientWidth;
    if (d > 4) {
      overflowing = true;
      scrollDist = d;
      scrollDur = Math.max(6, Math.round(d / 35) + 3); // longer titles take longer
    } else {
      overflowing = false;
    }
  });
</script>

{#if prompt}
  <div class="continue glass-solid" class:above-player={!!$player.current} role="dialog" aria-label="Currently listening">
    <span class="live" aria-label="Playing live" title="Playing live">
      <span class="bar bar1"></span><span class="bar bar2"></span><span class="bar bar3"></span>
    </span>
    <div class="text">
      <span class="head dim truncate">Currently listening on {prompt.deviceLabel}</span>
      <div class="title-scroll" bind:this={scrollEl}>
        <span
          class="title-inner"
          class:scrolling={overflowing}
          bind:this={innerEl}
          style={`--scroll-dist:${scrollDist}px;--scroll-dur:${scrollDur}s`}
        >{prompt.title}</span>
      </div>
      <span class="dim time">at {fmt(prompt.positionSec)}</span>
    </div>
    <div class="actions">
      <button class="close" onclick={dismiss} aria-label="Dismiss"><Icon name="close" size={16} /></button>
      <button class="btn btn-primary switch" onclick={resume}>Switch</button>
    </div>
  </div>
{/if}

<style>
  .continue {
    position: fixed;
    left: 0.75rem;
    right: auto;
    /* Hug the bottom-left. --player-bottom already accounts for the mobile tab bar. */
    bottom: calc(var(--player-bottom, 0.75rem) + 0.75rem);
    z-index: 30;
    width: min(26rem, calc(100vw - 1.5rem));
    display: flex;
    align-items: center;
    gap: 0.7rem;
    padding: 0.7rem 0.85rem;
    border-radius: var(--radius);
    /* Tween up from below into the bottom-left corner when it appears. */
    animation: continue-in 0.42s cubic-bezier(0.2, 0.75, 0.2, 1) both;
  }
  /* When a track is loaded locally, the now-playing bar occupies the bottom — sit just above it. */
  .continue.above-player { bottom: calc(var(--player-bottom, 0.75rem) + 4.65rem); }
  @keyframes continue-in {
    from { transform: translateY(calc(100% + 6rem)); opacity: 0; }
    to { transform: translateY(0); opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .continue { animation: none; }
  }

  /* Live "playing on another device" equalizer. */
  .live { display: inline-flex; align-items: flex-end; gap: 2px; height: 18px; width: 18px; flex-shrink: 0; }
  .live .bar {
    display: block; width: 3px; background: var(--accent); border-radius: 1.5px;
    transform-origin: bottom; animation: cl-eq 0.8s ease-in-out infinite alternate;
  }
  .live .bar1 { height: 60%; animation-delay: 0s; }
  .live .bar2 { height: 100%; animation-delay: 0.2s; }
  .live .bar3 { height: 75%; animation-delay: 0.1s; }
  @keyframes cl-eq { 0% { transform: scaleY(0.4); } 100% { transform: scaleY(1); } }

  .text { display: flex; flex-direction: column; gap: 0.1rem; min-width: 0; flex: 1; }
  .head { font-size: 0.78rem; }
  .time { font-size: 0.78rem; }

  /* Title that scrolls (marquee) only when it overflows the card. */
  .title-scroll { overflow: hidden; max-width: 100%; }
  .title-inner { display: inline-block; white-space: nowrap; font-weight: 600; font-size: 0.92rem; }
  .title-inner.scrolling { animation: title-marquee var(--scroll-dur, 8s) ease-in-out infinite; will-change: transform; }
  @keyframes title-marquee {
    0%, 14% { transform: translateX(0); }
    50%, 64% { transform: translateX(calc(-1 * var(--scroll-dist, 0px))); }
    100% { transform: translateX(0); }
  }

  .actions { display: flex; flex-direction: column; align-items: flex-end; gap: 0.4rem; flex-shrink: 0; }
  .switch { padding: 0.4rem 0.9rem; }
  .close {
    background: none; border: none; color: var(--text-dim); cursor: pointer;
    padding: 0.15rem; line-height: 0; border-radius: 6px;
    display: inline-flex; transition: color 0.13s, background 0.13s;
  }
  .close:hover { color: var(--text); background: var(--surface); }

  @media (prefers-reduced-motion: reduce) {
    .live .bar { animation: none; }
    .title-inner.scrolling { animation: none; }
  }
</style>
