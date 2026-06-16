<script lang="ts">
  /**
   * Flip deck — a grid of album tiles that periodically flip (front→back, like a
   * split-flap board) to reveal another album from the pool. Used for the
   * homepage "Something different" discovery section.
   *
   * Findability guarantees (so a glimpsed album is never lost forever):
   *  - Auto-flip PAUSES while the pointer/focus is anywhere in the deck — reach
   *    toward something and the churn stops.
   *  - The currently-shown face is always a real link, so it's one click away.
   *  - The pool CYCLES round-robin rather than discarding, so every album recurs.
   *  - prefers-reduced-motion renders a plain static grid of the whole pool.
   */
  import { onMount } from 'svelte';

  interface AlbumLike { id: string; name?: string; artist?: string; coverArt?: string }
  let { albums = [], slots = 8, intervalMs = 2200 }:
    { albums?: AlbumLike[]; slots?: number; intervalMs?: number } = $props();

  interface SlotState { front: AlbumLike; back: AlbumLike; flipped: boolean }

  const slotCount = $derived(Math.min(slots, albums.length));
  let deck = $state<SlotState[]>([]);
  let cursor = 0;        // next pool index to surface
  let flipSlot = 0;      // round-robin slot to flip next
  let reduced = $state(false);
  let paused = $state(false);
  let timer: ReturnType<typeof setInterval> | null = null;

  function visible(s: SlotState): AlbumLike { return s.flipped ? s.back : s.front; }

  // (Re)initialise the deck whenever the album pool changes (e.g. a refresh).
  $effect(() => {
    const n = albums.length;
    const count = Math.min(slots, n);
    const next: SlotState[] = [];
    for (let i = 0; i < count; i++) next.push({ front: albums[i], back: albums[i], flipped: false });
    deck = next;
    cursor = count;
    flipSlot = 0;
  });

  function tick() {
    const n = albums.length;
    if (paused || reduced || n <= slotCount) return;
    const i = flipSlot % deck.length;
    const s = deck[i];
    if (!s) return;
    const incoming = albums[cursor % n];
    cursor++;
    // Put the incoming album on the hidden face, then flip to reveal it.
    if (s.flipped) s.front = incoming; else s.back = incoming;
    s.flipped = !s.flipped;
    flipSlot++;
  }

  onMount(() => {
    reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduced) timer = setInterval(tick, intervalMs);
    return () => { if (timer) clearInterval(timer); };
  });
</script>

{#if reduced}
  <!-- Reduced motion: the whole pool as a plain, fully-browsable grid. -->
  <div class="deck-grid">
    {#each albums as a (a.id)}
      <a href={`/album/${a.id}`} class="tile-link">
        <img src={`/api/coverart/${a.coverArt ?? a.id}?size=200`} alt="" class="flat-cover" loading="lazy" />
        <div class="t-title truncate">{a.name}</div>
        <div class="t-artist dim truncate">{a.artist ?? ''}</div>
      </a>
    {/each}
  </div>
{:else}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="deck-grid"
    onmouseenter={() => (paused = true)}
    onmouseleave={() => (paused = false)}
    onfocusin={() => (paused = true)}
    onfocusout={() => (paused = false)}
  >
    {#each deck as s, i (i)}
      {@const a = visible(s)}
      <div class="tile">
        <div class="tile-inner" class:flipped={s.flipped}>
          <a class="face front" href={`/album/${s.front.id}`} aria-hidden={s.flipped} tabindex={s.flipped ? -1 : 0}>
            <img src={`/api/coverart/${s.front.coverArt ?? s.front.id}?size=200`} alt={s.front.name} class="flat-cover" loading="lazy" />
          </a>
          <a class="face back" href={`/album/${s.back.id}`} aria-hidden={!s.flipped} tabindex={s.flipped ? 0 : -1}>
            <img src={`/api/coverart/${s.back.coverArt ?? s.back.id}?size=200`} alt={s.back.name} class="flat-cover" loading="lazy" />
          </a>
        </div>
        <div class="t-title truncate">{a.name}</div>
        <div class="t-artist dim truncate">{a.artist ?? ''}</div>
      </div>
    {/each}
  </div>
{/if}

<style>
  .deck-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    gap: 1rem;
  }
  .tile { perspective: 900px; }
  .tile-inner {
    position: relative;
    width: 100%;
    aspect-ratio: 1;
    transform-style: preserve-3d;
    transition: transform .8s cubic-bezier(.5,.05,.2,1);
  }
  .tile-inner.flipped { transform: rotateY(180deg); }
  .face {
    position: absolute;
    inset: 0;
    backface-visibility: hidden;
    border-radius: 10px;
    overflow: hidden;
    display: block;
  }
  .face.back { transform: rotateY(180deg); }
  .flat-cover {
    width: 100%;
    aspect-ratio: 1;
    object-fit: cover;
    border-radius: 10px;
    background: var(--surface);
    display: block;
  }
  .tile-link { display: block; text-decoration: none; color: inherit; }
  .t-title { font-size: .85rem; font-weight: 500; margin-top: .4rem; }
  .t-artist { font-size: .78rem; }

  @media (prefers-reduced-motion: reduce) {
    .tile-inner { transition: none; }
  }
</style>
