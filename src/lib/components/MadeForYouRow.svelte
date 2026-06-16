<script lang="ts">
  import { player, toTrack } from '$lib/player/store';
  import { toast, toastError } from '$lib/components/toast';
  import Icon from '$lib/components/Icon.svelte';
  import type { Mix } from '$lib/server/mixes';

  let { mixes }: { mixes: Mix[] } = $props();

  let loadingId = $state<string | null>(null);

  async function playMix(mix: Mix) {
    if (loadingId) return;
    loadingId = mix.id;
    try {
      const res = await fetch('/api/mixes/tracks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ albumIds: mix.albumIds })
      });
      if (!res.ok) throw new Error('request failed');
      const songs = await res.json();
      if (!Array.isArray(songs) || songs.length === 0) {
        toastError('Nothing to play in this mix yet.');
        return;
      }
      player.playQueueShuffled(songs.map(toTrack));
      toast(`Playing ${mix.title}`);
    } catch {
      toastError('Could not start this mix.');
    } finally {
      loadingId = null;
    }
  }
</script>

<div class="scroll-row">
  {#each mixes as mix (mix.id)}
    <button
      class="mix-card"
      class:loading={loadingId === mix.id}
      onclick={() => playMix(mix)}
      aria-label={`Play ${mix.title}`}
    >
      <div class="collage" data-count={mix.coverArtIds.length}>
        {#each mix.coverArtIds as cover, idx (cover)}
          <span
            class="tile"
            style={`background-image:url(/api/coverart/${cover}?size=200); --i:${idx};`}
          ></span>
        {/each}
        <span class="scrim"></span>
        <span class="play-badge">
          <Icon name={loadingId === mix.id ? 'note' : 'play'} size={22} />
        </span>
      </div>
      <div class="mix-title truncate">{mix.title}</div>
      <div class="mix-sub dim truncate">{mix.subtitle}</div>
    </button>
  {/each}
</div>

<style>
  .scroll-row {
    display: flex;
    overflow-x: auto;
    gap: 0.6rem;
    scroll-snap-type: x proximity;
    padding-bottom: 0.5rem;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
    -ms-overflow-style: none;
  }
  .scroll-row::-webkit-scrollbar {
    display: none;
  }

  .mix-card {
    flex-shrink: 0;
    width: 160px;
    scroll-snap-align: start;
    background: none;
    border: none;
    padding: 0;
    text-align: left;
    color: var(--text);
    cursor: pointer;
  }

  .collage {
    position: relative;
    width: 160px;
    height: 160px;
    border-radius: 12px;
    overflow: hidden;
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr 1fr;
    background: var(--surface);
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
  }
  /* Fewer than 4 covers: let the available tiles fill the square. */
  .collage[data-count='1'] { grid-template-columns: 1fr; grid-template-rows: 1fr; }
  .collage[data-count='2'] { grid-template-rows: 1fr; }
  .collage[data-count='3'] .tile:first-child { grid-row: span 2; }

  .tile {
    background-size: cover;
    background-position: center;
    transform-origin: center;
    animation: drift 14s ease-in-out infinite alternate;
    animation-delay: calc(var(--i) * -3.5s);
  }

  .scrim {
    position: absolute;
    inset: 0;
    background: linear-gradient(180deg, transparent 45%, rgba(8, 10, 16, 0.55) 100%);
    pointer-events: none;
  }

  .play-badge {
    position: absolute;
    right: 0.55rem;
    bottom: 0.55rem;
    width: 40px;
    height: 40px;
    display: grid;
    place-items: center;
    border-radius: 999px;
    color: #0b0e14;
    background: var(--accent);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
    transform: translateY(6px) scale(0.85);
    opacity: 0;
    transition: transform 0.18s ease, opacity 0.18s ease;
  }
  .mix-card:hover .play-badge,
  .mix-card:focus-visible .play-badge,
  .mix-card.loading .play-badge {
    transform: translateY(0) scale(1);
    opacity: 1;
  }
  .mix-card.loading .play-badge {
    animation: pulse 1s ease-in-out infinite;
  }

  .mix-title {
    margin-top: 0.45rem;
    font-size: 0.9rem;
    font-weight: 600;
  }
  .mix-sub {
    font-size: 0.76rem;
  }

  @keyframes drift {
    from { transform: scale(1.08) translate(-2%, -2%); }
    to { transform: scale(1.18) translate(2%, 2%); }
  }
  @keyframes pulse {
    50% { opacity: 0.55; }
  }

  @media (prefers-reduced-motion: reduce) {
    .tile { animation: none; }
    .play-badge { transition: none; }
    .mix-card.loading .play-badge { animation: none; }
  }
</style>
