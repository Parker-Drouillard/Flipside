<script lang="ts">
  /**
   * Coverflow carousel — a 3D "jukebox" album browser. The centred album faces
   * the viewer; neighbours fan out into depth (compressed toward the edges so
   * many covers stay visible on wide screens). Pure-CSS 3D transforms.
   *
   * Interaction:
   *  - autoplay drifts through the covers, pausing while you interact (hover,
   *    focus, drag, wheel) and resuming after a short idle;
   *  - click a side cover to bring it to centre; click the centred cover to open;
   *  - drag / swipe horizontally (momentum on release) on touch;
   *  - mouse wheel / trackpad steps one cover at a time (no momentum).
   *
   * Reused by the shared-pool "Jukebox" density and the homepage "Recently added".
   * Honours prefers-reduced-motion (no autoplay, transitions disabled, still fully
   * navigable via arrows / click).
   */
  import { onMount, onDestroy } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';

  interface AlbumLike { id: string; name?: string; artist?: string; coverArt?: string }
  let {
    albums = [],
    size = 300,
    autoplay = true,
    autoplayMs = 3500
  }: { albums?: AlbumLike[]; size?: number; autoplay?: boolean; autoplayMs?: number } = $props();

  let center = $state(0);
  let stageW = $state(0);          // measured stage width → responsive side count
  let reduced = $state(false);
  let paused = $state(false);      // interaction pause (hover / focus / drag / wheel)
  let dir = 1;                     // autoplay ping-pong direction

  // Horizontal swipe/drag scrubs the centre index directly (no whole-track slide).
  let dragging = $state(false);

  // Effective cover size: shrinks on narrow viewports so several covers still fit
  // each side on a phone (the prop `size` is the cap on wide screens).
  const effSize = $derived(stageW ? Math.max(150, Math.min(size, Math.round(stageW * 0.52))) : size);

  // Spacing model: the first neighbour sits at G1; the rest fan out evenly to the
  // edge (GN), so covers pack tighter as more are shown. At least 3 per side.
  const G1 = $derived(effSize * 0.46);
  const edgeX = $derived(stageW ? stageW / 2 - effSize * 0.2 : effSize * 0.7);
  const maxSide = $derived.by(() => {
    if (!stageW) return 4;
    const fit = Math.floor((edgeX - G1) / (effSize * 0.16)) + 1;
    return Math.max(3, Math.min(12, fit));
  });
  const GN = $derived(maxSide > 1 ? Math.max(effSize * 0.1, (edgeX - G1) / (maxSide - 1)) : 0);

  // Horizontal travel (px) per one cover when swiping/dragging.
  const STEP = $derived(Math.max(42, effSize * 0.34));

  function clamp(i: number) { return Math.max(0, Math.min(albums.length - 1, i)); }
  function go(delta: number) { center = clamp(center + delta); }

  // Per-cover 3D transform from its signed offset `o` to centre.
  function styleFor(o: number): string {
    const a = Math.abs(o);
    const sgn = Math.sign(o);
    if (a === 0) return `transform:translateX(0) translateZ(0) rotateY(0); opacity:1; z-index:100;`;
    const x = sgn * (G1 + (a - 1) * GN);
    const z = -effSize * 0.35 - (a - 1) * effSize * 0.08;
    const ry = sgn * -58;
    const op = Math.max(0.22, 1 - a * 0.11);
    const br = Math.max(0.4, 1 - a * 0.09);
    return `transform:translateX(${x}px) translateZ(${z}px) rotateY(${ry}deg); opacity:${op}; filter:brightness(${br}); z-index:${100 - a};`;
  }

  function onItemClick(e: MouseEvent, idx: number) {
    if (idx !== center) { e.preventDefault(); center = idx; } // side → centre; centre → open (link)
  }

  // ── Autoplay (ping-pongs at the ends; paused during interaction) ───────────
  onMount(() => {
    reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!autoplay || reduced) return;
    const t = setInterval(() => {
      if (paused || dragging || albums.length <= 1) return;
      if (center >= albums.length - 1) dir = -1;
      else if (center <= 0) dir = 1;
      center = clamp(center + dir);
    }, autoplayMs);
    return () => clearInterval(t);
  });

  // Resume autoplay a short while after the last interaction.
  let resumeTimer: ReturnType<typeof setTimeout> | null = null;
  function pause() { paused = true; if (resumeTimer) clearTimeout(resumeTimer); }
  function scheduleResume(ms = 4000) {
    if (resumeTimer) clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => { paused = false; }, ms);
  }

  // ── Arrow buttons (PC): a click advances one cover; press-and-hold keeps going ─
  let holdTimeout: ReturnType<typeof setTimeout> | null = null;
  let holdInterval: ReturnType<typeof setInterval> | null = null;
  function startHold(d: 1 | -1) {
    pause();
    go(d); // immediate single step — a quick click moves exactly one
    holdTimeout = setTimeout(() => {
      holdInterval = setInterval(() => go(d), 170);
    }, 350);
  }
  function stopHold() {
    if (holdTimeout) { clearTimeout(holdTimeout); holdTimeout = null; }
    if (holdInterval) { clearInterval(holdInterval); holdInterval = null; }
    scheduleResume();
  }
  onDestroy(stopHold);

  // ── Drag / swipe (touch + mouse): scrub the index, capped momentum on release ─
  // Axis-locked so a vertical swipe scrolls the page (touch-action: pan-y) and only
  // a clearly-horizontal swipe drives the carousel. Scrubbing moves `center` one
  // cover per STEP px — no whole-track translate — so it never slides off or jumps
  // to a far album.
  let startX = 0, startY = 0, startCenter = 0, lastX = 0, lastT = 0, vel = 0;
  let axis: 'none' | 'x' | 'y' = 'none';
  function onPointerDown(e: PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    startX = lastX = e.clientX; startY = e.clientY; lastT = e.timeStamp;
    startCenter = center; vel = 0; axis = 'none'; dragging = false;
  }
  function onPointerMove(e: PointerEvent) {
    if (axis === 'y') return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (axis === 'none') {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      if (Math.abs(dy) > Math.abs(dx)) { axis = 'y'; return; } // vertical → let the page scroll
      axis = 'x'; dragging = true; pause();
      try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    }
    center = clamp(startCenter + Math.round(-dx / STEP));
    const dt = e.timeStamp - lastT;
    if (dt > 0) vel = (e.clientX - lastX) / dt; // px/ms (for the release flick)
    lastX = e.clientX; lastT = e.timeStamp;
  }
  function endDrag() {
    const wasHorizontal = axis === 'x';
    axis = 'none';
    dragging = false;
    if (!wasHorizontal) return;
    // A genuine flick adds a couple more covers in the swipe direction; capped low
    // so it never rockets across the whole list (a slow drag adds nothing).
    const extra = Math.max(-2, Math.min(2, Math.round(-vel * 3.5)));
    if (extra) center = clamp(center + extra);
    scheduleResume();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex a11y_no_static_element_interactions -->
<div
  class="cf-wrap"
  role="group"
  aria-roledescription="carousel"
  aria-label="Album coverflow"
  tabindex="0"
  onkeydown={(e) => {
    if (e.key === 'ArrowLeft') { go(-1); pause(); scheduleResume(); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { go(1); pause(); scheduleResume(); e.preventDefault(); }
  }}
  onmouseenter={pause}
  onmouseleave={() => scheduleResume(800)}
  onfocusin={pause}
  onfocusout={() => scheduleResume(800)}
  onpointerdown={onPointerDown}
  onpointermove={onPointerMove}
  onpointerup={endDrag}
  onpointercancel={endDrag}
>
  <div class="cf-stage" style={`--sz:${effSize}px`} bind:clientWidth={stageW}>
    <div class="cf-track">
      {#each albums as a, idx (a.id)}
        {@const o = idx - center}
        {#if Math.abs(o) <= maxSide}
          <a
            class="cf-item {o === 0 ? 'is-center' : ''}"
            style={styleFor(o)}
            href={`/album/${a.id}`}
            onclick={(e) => onItemClick(e, idx)}
            ondragstart={(e) => e.preventDefault()}
            aria-label={a.name}
            aria-hidden={o !== 0}
            tabindex={o === 0 ? 0 : -1}
          >
            <div class="cf-cover">
              <img src={`/api/coverart/${a.coverArt ?? a.id}?size=300`} alt="" loading="lazy" draggable="false" />
            </div>
            <div class="cf-reflect" aria-hidden="true">
              <img src={`/api/coverart/${a.coverArt ?? a.id}?size=300`} alt="" loading="lazy" draggable="false" />
            </div>
          </a>
        {/if}
      {/each}
    </div>
  </div>

  {#if albums.length > 1}
    <button
      class="cf-nav cf-prev"
      onpointerdown={(e) => { e.stopPropagation(); e.preventDefault(); startHold(-1); }}
      onpointerup={stopHold}
      onpointerleave={stopHold}
      onpointercancel={stopHold}
      onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(-1); pause(); scheduleResume(); } }}
      aria-label="Previous album"
    >
      <span style="transform:rotate(90deg);display:inline-flex"><Icon name="chevron-down" size={20} /></span>
    </button>
    <button
      class="cf-nav cf-next"
      onpointerdown={(e) => { e.stopPropagation(); e.preventDefault(); startHold(1); }}
      onpointerup={stopHold}
      onpointerleave={stopHold}
      onpointercancel={stopHold}
      onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(1); pause(); scheduleResume(); } }}
      aria-label="Next album"
    >
      <span style="transform:rotate(-90deg);display:inline-flex"><Icon name="chevron-down" size={20} /></span>
    </button>
  {/if}

  {#if albums[center]}
    <div class="cf-meta">
      <div class="cf-title truncate">{albums[center].name}</div>
      <div class="cf-artist dim truncate">{albums[center].artist ?? ''}</div>
    </div>
  {/if}
</div>

<style>
  /* isolate: confine the carousel's stacking context (incl. the nav arrows) so it
     can never paint over the sticky top nav / bottom tabs when scrolled past them. */
  .cf-wrap { position: relative; width: 100%; touch-action: pan-y; isolation: isolate; }
  .cf-wrap:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; border-radius: var(--radius); }

  .cf-stage {
    perspective: 1300px;
    height: calc(var(--sz) * 1.15);
    position: relative;
    overflow: hidden;
  }
  .cf-track {
    position: absolute;
    inset: 0;
    transform-style: preserve-3d;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .cf-item {
    position: absolute;
    width: var(--sz);
    height: var(--sz);
    transform-style: preserve-3d;
    transition: transform .45s cubic-bezier(.25,.6,.2,1), opacity .45s ease, filter .45s ease;
    cursor: pointer;
    text-decoration: none;
    will-change: transform;
  }
  .cf-cover {
    width: 100%;
    height: 100%;
    border-radius: 12px;
    overflow: hidden;
    background: var(--surface);
    box-shadow: 0 12px 36px rgba(0,0,0,.5);
  }
  .cf-item.is-center .cf-cover {
    box-shadow: 0 18px 50px rgba(0,0,0,.6);
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }
  .cf-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }

  .cf-reflect {
    position: absolute;
    top: 100%;
    left: 0;
    width: 100%;
    height: 55%;
    border-radius: 12px;
    overflow: hidden;
    transform: scaleY(-1);
    opacity: 0.16;
    -webkit-mask-image: linear-gradient(rgba(0,0,0,.7), transparent 70%);
            mask-image: linear-gradient(rgba(0,0,0,.7), transparent 70%);
    pointer-events: none;
  }
  .cf-reflect img { width: 100%; height: 100%; object-fit: cover; display: block; }

  .cf-nav {
    position: absolute;
    top: calc(50% - 1.5rem);
    transform: translateY(-50%);
    z-index: 20;
    width: 2.4rem;
    height: 2.4rem;
    border-radius: 999px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--surface-strong, rgba(255,255,255,.09));
    border: 1px solid var(--border);
    color: var(--text);
    cursor: pointer;
    backdrop-filter: blur(8px);
    transition: background .15s, border-color .15s;
  }
  .cf-nav:hover { background: var(--accent-soft); border-color: var(--accent); }
  .cf-prev { left: .25rem; }
  .cf-next { right: .25rem; }
  /* On phones, swipe is the way through albums — drop the arrows entirely. */
  @media (max-width: 640px) {
    .cf-nav { display: none; }
  }

  .cf-meta { text-align: center; margin-top: .5rem; }
  .cf-title { font-weight: 600; }
  .cf-artist { font-size: .85rem; }

  @media (prefers-reduced-motion: reduce) {
    .cf-item, .cf-track { transition: none; }
  }
</style>
