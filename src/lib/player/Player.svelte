<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { player, persistNow, createStorePort, diagnosticContext } from './store';
  import type { Vote } from './store';
  import { setCommandSink } from './commands';
  import { reportDiagnostic } from './diagnostics';
  import {
    PlaybackController,
    createAudioHandle,
    createRafTicker,
    createBrowserMediaSession
  } from './controller';
  import { fmt, resolveDuration } from './format';
  import Icon from '$lib/components/Icon.svelte';
  import FavoriteButton from '$lib/components/FavoriteButton.svelte';
  import type { LyricsResult } from '$lib/server/subsonic';

  // ── Props ────────────────────────────────────────────────────────────────
  let { crossfade = 0, streamQuality = 'high' }: { crossfade?: number; streamQuality?: string } = $props();

  // ── Presentation state (driven by the controller, never the writer) ───────
  let expanded = $state(false);
  let elapsed = $state(0);
  let duration = $state(0);
  let seeking = $state(false);

  // "Request lossless" preference layered on top of the user's stored
  // stream_quality. When on, stream URLs carry ?q=lossless (the route honours it).
  // It is initialised from the account default (lossless ⇒ on) and persisted to
  // localStorage so it survives reloads (see readLosslessPref + the effect below).
  const LOSSLESS_KEY = 'player.lossless';
  function readLosslessPref(fallback: boolean): boolean {
    if (typeof localStorage === 'undefined') return fallback;
    try {
      const v = localStorage.getItem(LOSSLESS_KEY);
      return v === null ? fallback : v === '1';
    } catch {
      return fallback;
    }
  }
  let losslessSession = $state(readLosslessPref(streamQuality === 'lossless'));

  // Effective quality actually requested from the stream route.
  let effectiveQuality = $derived(losslessSession ? 'lossless' : streamQuality);
  // The current track HAS a lossless (FLAC) source available.
  let losslessAvailable = $derived(($player.current?.suffix ?? '').toLowerCase() === 'flac');
  // We are requesting the untouched original (format=raw) for this track.
  let streamingLossless = $derived(effectiveQuality === 'lossless');
  // Single source of truth: we are ACTUALLY playing lossless FLAC right now.
  // The badge text, the rainbow animation, and the "FLAC available" hint are all
  // derived from this so they can never disagree (previously the animation keyed
  // off the toggle and kept glowing on non-FLAC tracks).
  let actuallyFlac = $derived(streamingLossless && losslessAvailable);
  let qualityBadge = $derived.by(() => {
    const suffix = ($player.current?.suffix ?? '').toUpperCase();
    if (streamingLossless) {
      // Requesting the original: it's lossless only when the source is FLAC.
      return losslessAvailable ? 'FLAC · Lossless' : `${suffix || 'Source'} · Original`;
    }
    if (effectiveQuality === 'saver') return '128k';
    return '320k';
  });

  // ── The single writer ──────────────────────────────────────────────────────
  // The controller is the ONLY code that touches the audio elements + Media
  // Session; the real-DOM adapters live in controller.ts (the one allowed place).
  let controller: PlaybackController | null = null;
  let audioEls: HTMLAudioElement[] = [];

  // ── Mount: build the controller, register the sink, issue the boot load ────
  onMount(() => {
    if (typeof document === 'undefined') return;
    const a = new Audio();
    const b = new Audio();
    a.preload = 'auto';
    b.preload = 'auto';
    // Keep them in the DOM so MediaSession + buffering behave like real players.
    a.style.display = 'none';
    b.style.display = 'none';
    document.body.appendChild(a);
    document.body.appendChild(b);
    audioEls = [a, b];

    controller = new PlaybackController({
      elements: [createAudioHandle(a), createAudioHandle(b)],
      ticker: createRafTicker(),
      // setTimeout (not rAF) drives the stall-recovery watchdog: rAF is frozen on
      // a hidden tab, which is exactly when a backgrounded stream stalls.
      timer: {
        set: (fn, ms) => setTimeout(fn, ms),
        clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
      },
      now: () => performance.now(),
      mediaSession: createBrowserMediaSession(),
      streamUrl: (id) => `/api/stream/${id}${losslessSession ? '?q=lossless' : ''}`,
      port: createStorePort(),
      crossfadeSec: crossfade,
      onPosition: (pos) => {
        if (!seeking) elapsed = pos.elapsed;
        duration = pos.duration;
      },
      onPrevious: () => player.prev(),
      // Anomaly telemetry: the controller reports stalls / rejected plays; we
      // enrich with the store's source + queue index and beacon it (tagged with
      // visibilityState server-side context). Helps surface "pauses while locked".
      onDiagnostic: (event, detail) => {
        const ctx = diagnosticContext();
        reportDiagnostic(event, {
          source: ctx.source,
          trackId: detail?.trackId ?? ctx.trackId,
          positionSec: detail?.positionSec ?? ctx.positionSec,
          queueIndex: ctx.queueIndex,
          detail: detail?.detail ?? null
        });
      }
    });

    // Register the command sink: store intents now flow into the controller.
    setCommandSink(controller.handleCommand);

    // Boot load: restore the saved current track PAUSED, with the restore-seek
    // payload. The controller applies the seek on loadedmetadata and calls
    // port.consumeRestore. Then announce the up-next so standby is warmed.
    const st = get(player);
    if (st.current) {
      controller.load(st.current, {
        autoplay: false,
        resumeAtSec: st.restoredElapsedSec > 0 ? st.restoredElapsedSec : undefined,
        expectId: st.restoredTrackId ?? st.current.id
      });
      const next = st.index >= 0 ? (st.tracks[st.index + 1] ?? null) : null;
      controller.syncUpNext(next, st.repeat !== 'one' || !!st.station);
      lyrics = lyricsCache.get(st.current.id) ?? null;
    }
  });

  onDestroy(() => {
    setCommandSink(null);
    // The controller stops + clears both elements on destroy; we only detach
    // them from the DOM here (no direct element control in the presentation).
    controller?.destroy();
    controller = null;
    for (const el of audioEls) {
      try { el.remove(); } catch { /* ignore */ }
    }
    audioEls = [];
    if (lyricsScrollTimer) clearTimeout(lyricsScrollTimer);
  });

  // Forward runtime crossfade-setting changes to the controller.
  $effect(() => {
    const cf = crossfade;
    controller?.setCrossfadeSec(cf);
  });

  // Persist the lossless preference so it survives reloads (decision: remember).
  $effect(() => {
    const on = losslessSession;
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(LOSSLESS_KEY, on ? '1' : '0');
    } catch {
      /* storage full / disabled — preference simply won't persist */
    }
  });

  // ── Queue panel state ────────────────────────────────────────────────────
  let queueOpen = $state(false);

  // ── Lyrics state ──────────────────────────────────────────────────────────
  let lyricsOpen = $state(false);
  let lyricsCache = new Map<string, LyricsResult | null>();
  let lyrics: LyricsResult | null = $state(null);
  let lyricsLoading = $state(false);
  // Auto-scroll is paused for 3s after the user manually scrolls the lyrics panel.
  let lyricsAutoScroll = $state(true);
  let lyricsScrollTimer: ReturnType<typeof setTimeout> | null = null;
  let lyricsPanel: HTMLElement | undefined = $state();

  // Lock the page behind the sheet while it's open — touches that the sheet
  // doesn't consume must not scroll the underlying page.
  $effect(() => {
    if (typeof document === 'undefined') return;
    if (expanded) {
      const prev = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => { document.body.style.overflow = prev; };
    }
  });
  let lyricsLines: HTMLElement[] = $state([]);

  // ── Reset lyrics when the current track changes ───────────────────────────
  let _lastLyricsTrackId: string | null = null;
  $effect(() => {
    const cur = $player.current;
    const id = cur?.id ?? null;
    if (id !== _lastLyricsTrackId) {
      _lastLyricsTrackId = id;
      lyrics = id ? (lyricsCache.get(id) ?? null) : null;
      lyricsAutoScroll = true;
    }
  });

  // ── Load lyrics when the lyrics panel is open and the track changes ───────
  $effect(() => {
    const st = $player;
    if (!lyricsOpen || !st.current) return;
    const id = st.current.id;
    if (lyricsCache.has(id)) {
      lyrics = lyricsCache.get(id) ?? null;
      return;
    }
    lyricsLoading = true;
    fetch(`/api/lyrics/${id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: LyricsResult | null) => {
        lyricsCache.set(id, data);
        if ($player.current?.id === id) {
          lyrics = data;
        }
      })
      .catch(() => {
        lyricsCache.set(id, null);
        if ($player.current?.id === id) {
          lyrics = null;
        }
      })
      .finally(() => {
        lyricsLoading = false;
      });
  });

  // ── Active lyric line (binary search on elapsed ms) ──────────────────────
  let activeLyricIndex = $derived.by(() => {
    if (!lyrics?.synced || !lyrics.lines.length) return -1;
    const elapsedMs = elapsed * 1000;
    let lo = 0;
    let hi = lyrics.lines.length - 1;
    let result = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const startMs = lyrics.lines[mid].startMs ?? 0;
      if (startMs <= elapsedMs) {
        result = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return result;
  });

  // ── Auto-scroll the active lyric line into view ───────────────────────────
  $effect(() => {
    if (!lyricsAutoScroll) return;
    const idx = activeLyricIndex;
    if (idx < 0) return;
    const el = lyricsLines[idx];
    // Scroll ONLY the lyrics panel — scrollIntoView would also scroll ancestor
    // containers (the sheet / the page behind it) and fight manual scrolling.
    if (el && lyricsPanel) {
      lyricsPanel.scrollTo({
        top: el.offsetTop - lyricsPanel.clientHeight / 2 + el.clientHeight / 2,
        behavior: 'smooth'
      });
    }
  });

  function onLyricsScroll() {
    lyricsAutoScroll = false;
    if (lyricsScrollTimer) clearTimeout(lyricsScrollTimer);
    lyricsScrollTimer = setTimeout(() => {
      lyricsAutoScroll = true;
    }, 3000);
  }

  function toggleLyrics() {
    lyricsOpen = !lyricsOpen;
    if (lyricsOpen) queueOpen = false; // siblings: opening one closes the other
  }

  function toggleQueue() {
    queueOpen = !queueOpen;
    if (queueOpen) lyricsOpen = false; // siblings: opening one closes the other
  }

  /** User action: jump to a queue track. */
  function userJumpTo(index: number) {
    player.jumpTo(index);
  }

  // ── Utility ───────────────────────────────────────────────────────────────
  // `fmt` + `resolveDuration` are imported from ./format (non-finite/negative
  // safe). The seek max + both time labels resolve through resolveDuration so a
  // non-finite el.duration (pre-loadedmetadata) or a NaN metadata durationSec can
  // never leak "NaN:NaN" / a NaN slider max into the UI (E1).
  let seekDuration = $derived(resolveDuration(duration, $player.current?.durationSec));

  function collapse() {
    expanded = false;
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && expanded) collapse();
  }

  // ── Gestures → controller (single writer) ─────────────────────────────────
  // Transport gestures drive the controller's element-owning methods directly;
  // queue/session changes go through store intents (which dispatch commands).
  function userPrev() {
    player.prev();
  }
  function userNext() {
    controller?.advance('skip');
  }
  async function userVote(v: Vote) {
    // The store handles feedback + the dislike-skip resolution and dispatches a
    // `load` command; the controller drives the audio. Nothing to do here.
    await player.vote(v);
  }
  function userPlayPause() {
    controller?.toggle();
  }
  function userSeek(val: number) {
    elapsed = val;
    controller?.seek(val);
  }
  function toggleLossless() {
    losslessSession = !losslessSession;
    // Re-point the current track at the new quality, preserving position + play state.
    const st = get(player);
    if (st.current && controller) {
      controller.load(st.current, { autoplay: st.playing, resumeAtSec: elapsed, expectId: st.current.id });
    }
  }

  // ── Persistence + visibility (no element access here) ─────────────────────
  function handlePageHide() {
    if (controller) controller.flushPosition();
    else persistNow(elapsed);
  }
  function handleVisibilityChange() {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      if (controller) controller.flushPosition();
      else persistNow(elapsed);
    } else {
      controller?.handleVisibilityVisible();
    }
  }
</script>

<svelte:window onkeydown={onKeydown} onpagehide={handlePageHide} onvisibilitychange={handleVisibilityChange} />

{#if $player.current}
  {#if expanded}
    <!-- Full-screen Now Playing sheet -->
    <div class="now-playing-sheet glass" role="dialog" aria-modal="true" aria-label="Now Playing">
      <!-- Sheet header: collapse + queue toggle -->
      <div class="sheet-header">
        <button class="btn btn-icon collapse-btn" onclick={collapse} aria-label="Collapse now playing">
          <Icon name="chevron-down" size={28} />
        </button>
        <button
          class="btn btn-icon queue-toggle-btn {queueOpen ? 'btn-active' : ''}"
          onclick={toggleQueue}
          aria-label="Toggle queue"
          aria-pressed={queueOpen}
        >
          <Icon name="queue" size={24} />
        </button>
      </div>

      <!-- Station chip -->
      {#if $player.station}
        <div class="sheet-station-chip">
          <span class="station-chip"><Icon name="radio" size={14} /> {$player.station.name}</span>
          {#if $player.degraded}<span class="dim" style="font-size:.75rem"> · station engine offline — shuffling</span>{/if}
        </div>
      {/if}

      <!-- Large artwork -->
      <div class="sheet-artwork-wrap">
        <img
          src={`/api/coverart/${$player.current.coverArtId}?size=512`}
          alt=""
          class="sheet-artwork"
        />
      </div>

      <!-- Title + artist -->
      <div class="sheet-meta">
        <h2 class="sheet-title truncate">{$player.current.title}</h2>
        <div class="dim sheet-artist truncate">{$player.current.artist}</div>
        <div class="sheet-meta-actions">
          <FavoriteButton id={$player.current.id} size={24} />
          <button
            class="quality-badge {actuallyFlac ? 'quality-badge-on' : ''}"
            onclick={toggleLossless}
            aria-pressed={losslessSession}
            aria-label="Toggle lossless streaming"
            title={losslessAvailable ? 'Tap to toggle lossless streaming' : 'No lossless source for this track'}
          >
            {qualityBadge}{#if losslessAvailable && !streamingLossless} · FLAC available{/if}
          </button>
        </div>
      </div>

      <!-- Seek bar -->
      <div class="sheet-seek">
        <input
          type="range"
          class="seek-range"
          min={0}
          max={seekDuration}
          value={elapsed}
          step={1}
          aria-label="Seek"
          onpointerdown={() => { seeking = true; }}
          onpointerup={() => { seeking = false; }}
          oninput={(e) => {
            userSeek((e.target as HTMLInputElement).valueAsNumber);
          }}
        />
        <div class="seek-labels">
          <span class="dim">{fmt(elapsed)}</span>
          <span class="dim">{fmt(seekDuration)}</span>
        </div>
      </div>

      <!-- Transport row (shuffle · prev · play/pause · next · repeat) -->
      <div class="sheet-transport">
        <button
          class="btn btn-icon sheet-mode-btn {$player.shuffle && !$player.station ? 'sheet-mode-btn-on' : ''}"
          onclick={() => player.toggleShuffle()}
          aria-label="Shuffle"
          aria-pressed={$player.shuffle}
          aria-disabled={!!$player.station}
          disabled={!!$player.station}
        >
          <Icon name="shuffle" size={24} />
        </button>
        <button class="btn btn-icon" onclick={userPrev} aria-label="Previous"><Icon name="prev" size={28} /></button>
        <button class="btn btn-icon btn-primary sheet-playpause" onclick={userPlayPause} aria-label="Play/pause">
          <Icon name={$player.playing ? 'pause' : 'play'} size={36} />
        </button>
        <button class="btn btn-icon" onclick={userNext} aria-label="Next"><Icon name="next" size={28} /></button>
        <button
          class="btn btn-icon sheet-mode-btn {$player.repeat !== 'off' && !$player.station ? 'sheet-mode-btn-on' : ''}"
          onclick={() => player.cycleRepeat()}
          aria-label="Repeat: {$player.repeat}"
          aria-disabled={!!$player.station}
          disabled={!!$player.station}
        >
          <Icon name={$player.repeat === 'one' ? 'repeat-one' : 'repeat'} size={24} />
        </button>
      </div>

      <!-- Thumbs row (station mode only) -->
      {#if $player.station}
        <div class="sheet-thumbs">
          <button
            class="btn btn-icon {$player.lastVote === 'like' ? 'btn-active' : ''}"
            onclick={() => userVote('like')}
            aria-label={$player.lastVote === 'like' ? 'Like (tap again to undo)' : 'Like'}
          >
            <Icon name="thumb-up" size={24} />
          </button>
          <button
            class="btn btn-icon btn-danger {$player.lastVote === 'dislike' ? 'btn-active' : ''}"
            onclick={() => userVote('dislike')}
            aria-label={$player.lastVote === 'dislike' ? 'Dislike and skip (tap again to undo)' : 'Dislike and skip'}
          >
            <Icon name="thumb-down" size={24} />
          </button>
        </div>
      {/if}

      <!-- Lyrics toggle -->
      <div class="sheet-lyrics-toggle">
        <button class="btn lyrics-btn {lyricsOpen ? 'lyrics-btn-active' : ''}" onclick={toggleLyrics} aria-pressed={lyricsOpen}>
          Lyrics
        </button>
      </div>

      <!-- Lyrics panel -->
      {#if lyricsOpen}
        <div
          class="sheet-lyrics-panel"
          bind:this={lyricsPanel}
          onscroll={onLyricsScroll}
          role="region"
          aria-label="Lyrics"
        >
          {#if lyricsLoading}
            <p class="dim lyrics-status">Loading lyrics…</p>
          {:else if lyrics === null}
            <p class="dim lyrics-status">No lyrics for this track</p>
          {:else if lyrics.synced}
            {#each lyrics.lines as line, i}
              <p
                bind:this={lyricsLines[i]}
                class="lyric-line {activeLyricIndex === i ? 'lyric-active' : ''}"
              >{line.text}</p>
            {/each}
          {:else}
            {#each lyrics.lines as line}
              <p class="lyric-line">{line.text}</p>
            {/each}
          {/if}
        </div>
      {/if}

      <!-- Queue panel (sibling to lyrics panel — opening one closes the other) -->
      {#if queueOpen}
        <div class="sheet-queue-panel" role="region" aria-label="Playing next">
          <h3 class="queue-heading">Playing next</h3>
          {#if $player.station}
            <p class="dim queue-station-note">Picked by the station</p>
          {/if}
          {#if $player.tracks.slice($player.index + 1).length === 0}
            <p class="dim queue-empty">No tracks queued</p>
          {:else}
            {#each $player.tracks.slice($player.index + 1) as t, i}
              <div class="queue-row">
                <button
                  class="queue-row-meta"
                  onclick={() => userJumpTo($player.index + 1 + i)}
                  aria-label="Play {t.title}"
                >
                  <img
                    src={`/api/coverart/${t.coverArtId}?size=96`}
                    alt=""
                    class="queue-thumb"
                  />
                  <div class="queue-track-info">
                    <div class="truncate queue-track-title">{t.title}</div>
                    <div class="dim truncate queue-track-artist">{t.artist}</div>
                  </div>
                </button>
                <button
                  class="btn btn-icon queue-remove-btn"
                  onclick={() => player.removeAt($player.index + 1 + i)}
                  aria-label="Remove {t.title} from queue"
                >
                  <Icon name="trash" size={16} />
                </button>
              </div>
            {/each}
          {/if}
        </div>
      {/if}
    </div>
  {:else}
    <!-- Mini bar (collapsed) -->
    <div class="glass player-bar">
      <button class="meta-expand-btn" onclick={() => { expanded = true; }} aria-label="Expand now playing">
        <img src={`/api/coverart/${$player.current.coverArtId}?size=96`} alt="" width="48" height="48" style="border-radius:8px;cursor:pointer" />
        <div class="meta" style="cursor:pointer">
          <div class="truncate">{$player.current.title}</div>
          <div class="dim truncate" style="font-size:.8rem">
            {#if $player.station}<span class="station-chip"><Icon name="radio" size={12} /> {$player.station.name}</span> · {/if}
            {$player.current.artist} · {fmt(elapsed)} / {fmt($player.current.durationSec)}
            {#if $player.degraded} · <span class="dim">station engine offline — shuffling</span>{/if}
          </div>
        </div>
      </button>
      {#if $player.station}
        <button class="btn btn-icon {$player.lastVote === 'like' ? 'btn-active' : ''}" onclick={() => userVote('like')} aria-label={$player.lastVote === 'like' ? 'Like (tap again to undo)' : 'Like'}>
          <Icon name="thumb-up" />
        </button>
        <button class="btn btn-icon btn-danger {$player.lastVote === 'dislike' ? 'btn-active' : ''}" onclick={() => userVote('dislike')} aria-label={$player.lastVote === 'dislike' ? 'Dislike and skip (tap again to undo)' : 'Dislike and skip'}>
          <Icon name="thumb-down" />
        </button>
      {/if}
      <button class="btn btn-icon" onclick={userPrev} aria-label="Previous"><Icon name="prev" /></button>
      <button class="btn btn-icon btn-primary" onclick={userPlayPause} aria-label="Play/pause">
        <Icon name={$player.playing ? 'pause' : 'play'} size={24} />
      </button>
      <button class="btn btn-icon" onclick={userNext} aria-label="Next"><Icon name="next" /></button>
    </div>
  {/if}
{/if}

<style>
  /* ---- mini bar ---- */
  .player-bar {
    position: fixed;
    bottom: var(--player-bottom, 0.75rem);
    left: 0.75rem;
    right: 0.75rem;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.55rem 0.75rem;
    z-index: 10;
    /* Override the very-transparent .glass --surface with a dedicated, clearly
       visible now-playing-bar background; keep .glass's border + blur. */
    background: var(--player-surface);
  }
  .meta { flex: 1; min-width: 0; }
  .station-chip { display: inline-flex; align-items: center; gap: 0.25rem; color: var(--accent); }

  /* ---- full-screen sheet ---- */
  .now-playing-sheet {
    position: fixed;
    inset: 0;
    z-index: 30;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 1rem 1.5rem 2rem;
    overflow-y: auto;
    overscroll-behavior: contain; /* don't hand momentum to the page behind */
    touch-action: pan-y;
    /* glass backdrop */
    background: rgba(15, 17, 23, 0.82);
    backdrop-filter: blur(32px);
    -webkit-backdrop-filter: blur(32px);
    border-radius: 0;
    border: none;
  }

  .sheet-header {
    width: 100%;
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 0.5rem;
  }

  .collapse-btn {
    padding: 0.4rem;
  }

  .sheet-station-chip {
    margin-bottom: 0.75rem;
    font-size: 0.85rem;
  }

  .sheet-artwork-wrap {
    width: 100%;
    display: flex;
    justify-content: center;
    margin-bottom: 1.5rem;
  }

  .sheet-artwork {
    width: min(70vw, 420px);
    height: min(70vw, 420px);
    object-fit: cover;
    border-radius: 16px;
    box-shadow: 0 8px 40px rgba(0,0,0,0.5);
  }

  .sheet-meta {
    width: 100%;
    max-width: 480px;
    text-align: center;
    margin-bottom: 1.25rem;
  }

  .sheet-title {
    font-size: 1.4rem;
    margin: 0 0 0.25rem;
  }

  .sheet-artist {
    font-size: 1rem;
  }

  .sheet-meta-actions {
    margin-top: 0.6rem;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
  }

  .quality-badge {
    padding: 0.18rem 0.6rem;
    font-size: 0.72rem;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--text-dim);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 999px;
    cursor: pointer;
    transition: color 0.13s, border-color 0.13s, background 0.13s;
  }
  .quality-badge:hover { color: var(--text); border-color: var(--text-dim); }

  /* Active lossless FLAC: the rainbow drifts through the OUTLINE and the TEXT,
     while the pill background stays muted/semi-translucent like the normal badge.
     The animated ring (::after) is a masked gradient border; the fill (::before)
     is the regular translucent surface. Scoped to the -on state; honours
     prefers-reduced-motion below. */
  .quality-badge-on {
    position: relative;
    border-color: transparent;
    /* Rainbow text via background-clip; the pill fill comes from ::before. */
    background-image: linear-gradient(
      90deg,
      #ff5f6d, #ffc371, #f7f95b, #5dfc8b, #5ad1ff, #9b8cff, #ff5f6d
    );
    background-size: 200% 100%;
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    -webkit-text-fill-color: transparent;
    animation: quality-rainbow 6s linear infinite;
    /* Keep glyphs legible over the translucent fill. */
    filter: drop-shadow(0 1px 1px rgba(0, 0, 0, 0.45));
  }
  .quality-badge-on:hover { color: transparent; }
  /* Muted translucent pill fill (sits behind the text). */
  .quality-badge-on::before {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: 999px;
    background: var(--surface);
    z-index: -2;
  }
  /* Animated rainbow outline: a gradient ring drawn via mask-exclude. */
  .quality-badge-on::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: 999px;
    padding: 1px;
    background-image: linear-gradient(
      90deg,
      #ff5f6d, #ffc371, #f7f95b, #5dfc8b, #5ad1ff, #9b8cff, #ff5f6d
    );
    background-size: 200% 100%;
    animation: quality-rainbow 6s linear infinite;
    -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
    -webkit-mask-composite: xor;
            mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
            mask-composite: exclude;
    z-index: -1;
    pointer-events: none;
  }
  @keyframes quality-rainbow {
    to { background-position: 200% 50%; }
  }
  @media (prefers-reduced-motion: reduce) {
    .quality-badge-on,
    .quality-badge-on::after { animation: none; background-position: 0% 50%; }
  }

  /* ---- seek bar ---- */
  .sheet-seek {
    width: 100%;
    max-width: 480px;
    margin-bottom: 1.5rem;
  }

  .seek-range {
    width: 100%;
    accent-color: var(--accent);
    cursor: pointer;
    height: 4px;
  }

  .seek-labels {
    display: flex;
    justify-content: space-between;
    font-size: 0.75rem;
    margin-top: 0.25rem;
  }

  /* ---- transport ---- */
  .sheet-transport {
    display: flex;
    align-items: center;
    gap: 1.5rem;
    margin-bottom: 1.25rem;
  }

  .sheet-playpause {
    padding: 0.75rem;
  }

  /* ---- thumbs ---- */
  .sheet-thumbs {
    display: flex;
    gap: 1rem;
  }
  .meta-expand-btn {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    flex: 1;
    min-width: 0;
    background: none;
    border: none;
    padding: 0;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .meta-expand-btn .meta { flex: 1; min-width: 0; }

  /* ---- lyrics ---- */
  .sheet-lyrics-toggle {
    margin-top: 0.5rem;
    margin-bottom: 0.5rem;
  }

  .lyrics-btn {
    background: rgba(255,255,255,0.08);
    border: 1px solid rgba(255,255,255,0.15);
    border-radius: 20px;
    padding: 0.35rem 1.1rem;
    font-size: 0.85rem;
    color: inherit;
    cursor: pointer;
    transition: background 0.15s;
  }

  .lyrics-btn-active {
    background: rgba(255,255,255,0.18);
    border-color: var(--accent);
    color: var(--accent);
  }

  .sheet-lyrics-panel {
    width: 100%;
    max-width: 480px;
    min-height: 10rem; /* never collapses to a single line inside the sheet's flex column */
    flex-shrink: 0;    /* the sheet itself scrolls instead of crushing this panel */
    max-height: 40vh;
    overflow-y: auto;
    padding: 0.5rem 0 1rem;
    text-align: center;
    overscroll-behavior: contain;
  }

  .lyric-line {
    margin: 0;
    padding: 0.45rem 0;
    font-size: 1rem;
    line-height: 1.5;
    color: rgba(255,255,255,0.45);
    transition: color 0.2s, font-size 0.2s;
  }

  .lyric-active {
    color: var(--accent);
    font-size: 1.08rem;
  }

  .lyrics-status {
    margin: 1rem 0;
    font-size: 0.9rem;
  }

  /* ---- queue toggle button ---- */
  .queue-toggle-btn {
    padding: 0.4rem;
    opacity: 0.6;
    transition: opacity 0.15s, color 0.15s;
  }

  .queue-toggle-btn.btn-active {
    opacity: 1;
    color: var(--accent);
  }

  /* ---- transport mode buttons (shuffle / repeat) ---- */
  .sheet-mode-btn {
    opacity: 0.45;
    transition: opacity 0.15s, color 0.15s;
  }

  .sheet-mode-btn-on {
    opacity: 1;
    color: var(--accent);
  }

  .sheet-mode-btn:disabled {
    opacity: 0.2;
    cursor: not-allowed;
  }

  /* ---- queue panel ---- */
  .sheet-queue-panel {
    width: 100%;
    max-width: 480px;
    max-height: 40vh;
    overflow-y: auto;
    padding: 0.25rem 0 1rem;
    overscroll-behavior: contain;
  }

  .queue-heading {
    font-size: 0.85rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: rgba(255,255,255,0.5);
    margin: 0 0 0.5rem;
  }

  .queue-station-note {
    font-size: 0.78rem;
    margin: 0 0 0.5rem;
  }

  .queue-empty {
    font-size: 0.88rem;
    padding: 0.5rem 0;
  }

  .queue-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.3rem 0;
    border-bottom: 1px solid rgba(255,255,255,0.07);
  }

  .queue-row-meta {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    flex: 1;
    min-width: 0;
    background: none;
    border: none;
    padding: 0;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .queue-row-meta:hover .queue-track-title {
    color: var(--accent);
  }

  .queue-thumb {
    width: 36px;
    height: 36px;
    border-radius: 4px;
    object-fit: cover;
    flex-shrink: 0;
  }

  .queue-track-info {
    flex: 1;
    min-width: 0;
  }

  .queue-track-title {
    font-size: 0.88rem;
    font-weight: 500;
  }

  .queue-track-artist {
    font-size: 0.78rem;
  }

  .queue-remove-btn {
    opacity: 0.45;
    flex-shrink: 0;
  }

  .queue-remove-btn:hover {
    opacity: 1;
    color: var(--danger, #e05);
  }
</style>
