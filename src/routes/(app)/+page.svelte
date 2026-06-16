<script lang="ts">
  import Icon from '$lib/components/Icon.svelte';
  import JukeboxView from '$lib/components/JukeboxView.svelte';
  import FlipDeckView from '$lib/components/FlipDeckView.svelte';
  import MadeForYouRow from '$lib/components/MadeForYouRow.svelte';
  import { player } from '$lib/player/store';
  import type { SubsonicAlbum } from '$lib/server/subsonic';

  let { data } = $props();

  let randomAlbums: SubsonicAlbum[] = $state([...data.random]);
  let refreshing = $state(false);

  async function refreshRandom() {
    if (refreshing) return;
    refreshing = true;
    try {
      const res = await fetch('/api/library/albums?type=random');
      if (res.ok) {
        randomAlbums = await res.json();
      }
    } finally {
      refreshing = false;
    }
  }
</script>

<section class="section">
  <div class="quick-access">
    <a href="/liked" class="quick-card glass">
      <span class="quick-icon"><Icon name="heart" size={20} /></span>
      <span>Liked Songs</span>
    </a>
    <a href="/library" class="quick-card glass">
      <span class="quick-icon quick-icon-lib"><Icon name="library" size={20} /></span>
      <span>Library</span>
    </a>
  </div>
</section>

{#if data.mixes.length}
  <section class="section">
    <h2 class="section-heading">Made for you</h2>
    <MadeForYouRow mixes={data.mixes} />
  </section>
{/if}

{#if data.stations.length}
  <section class="section">
    <h2 class="section-heading">Your stations</h2>
    <div class="scroll-row">
      {#each data.stations as s (s.id)}
        <button
          class="pill btn"
          onclick={() => player.startStation({ id: s.id, name: s.name })}
          aria-label={`Play ${s.name} station`}
        >
          <Icon name="radio" size={16} />
          {s.name}
        </button>
      {/each}
      <a href="/stations" class="pill btn">+ New station</a>
    </div>
  </section>
{/if}

{#if data.recent.length}
  <section class="section">
    <h2 class="section-heading">Recently played</h2>
    <div class="scroll-row album-row">
      {#each data.recent as a (a.id)}
        <a href={`/album/${a.id}`} class="album-card">
          <img src={`/api/coverart/${a.coverArt ?? a.id}?size=200`} alt="" class="album-cover" loading="lazy" />
          <div class="album-title truncate">{a.name}</div>
          <div class="album-artist dim truncate">{a.artist ?? ''}</div>
        </a>
      {/each}
    </div>
  </section>
{/if}

{#if data.newest.length}
  <section class="section">
    <h2 class="section-heading">Recently added</h2>
    <JukeboxView albums={data.newest} size={220} />
  </section>
{/if}

{#if randomAlbums.length}
  <section class="section">
    <div class="section-header">
      <h2 class="section-heading">Something different</h2>
      <button
        class="btn btn-icon refresh-btn"
        onclick={refreshRandom}
        disabled={refreshing}
        aria-label="Refresh random albums"
      >
        <Icon name="refresh" size={16} />
      </button>
    </div>
    <FlipDeckView albums={randomAlbums} />
  </section>
{/if}

{#if data.genres.length}
  <section class="section">
    <div class="section-header">
      <h2 class="section-heading">Genres</h2>
      <a href="/genres" class="dim genres-link">All genres &rarr;</a>
    </div>
    <div class="scroll-row genre-row">
      {#each data.genres as g (g.value)}
        <a href={`/genre/${encodeURIComponent(g.value)}`} class="genre-chip">
          {g.value}
          <span class="chip-count dim">{g.albumCount}</span>
        </a>
      {/each}
    </div>
  </section>
{/if}

<style>
  .section {
    margin-bottom: 2rem;
  }

  .quick-access { display: flex; gap: 0.75rem; flex-wrap: wrap; }
  .quick-card {
    display: flex; align-items: center; gap: 0.6rem;
    padding: 0.7rem 1rem; border-radius: var(--radius);
    color: var(--text); font-weight: 600; text-decoration: none;
    transition: background 0.13s;
  }
  .quick-card:hover { background: var(--surface-strong); }
  .quick-icon {
    display: inline-flex; align-items: center; justify-content: center;
    width: 34px; height: 34px; border-radius: 8px; color: #fff;
    background: linear-gradient(135deg, var(--accent), var(--danger));
  }
  .quick-icon-lib { background: linear-gradient(135deg, #6a7cff, var(--accent)); }

  .section-heading {
    margin: 0 0 0.75rem;
  }

  .section-header {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-bottom: 0.75rem;
  }

  .section-header .section-heading {
    margin: 0;
  }

  .refresh-btn {
    flex-shrink: 0;
  }

  .genres-link {
    font-size: 0.85rem;
    margin-left: auto;
  }

  /* Horizontal scroll rows */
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

  /* Pill row for stations */
  .pill {
    flex-shrink: 0;
    scroll-snap-align: start;
    white-space: nowrap;
  }

  /* Album row */
  .album-row {
    align-items: flex-start;
  }

  .album-card {
    flex-shrink: 0;
    width: 140px;
    scroll-snap-align: start;
    color: var(--text);
    text-decoration: none;
  }

  .album-cover {
    width: 140px;
    height: 140px;
    object-fit: cover;
    border-radius: 10px;
    background: var(--surface);
    display: block;
  }

  .album-title {
    margin-top: 0.4rem;
    font-size: 0.85rem;
  }

  .album-artist {
    font-size: 0.78rem;
  }

  /* Genre row */
  .genre-row {
    flex-wrap: nowrap;
  }

  .genre-chip {
    flex-shrink: 0;
    scroll-snap-align: start;
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.4rem 0.85rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 999px;
    color: var(--text);
    text-decoration: none;
    font-size: 0.85rem;
    white-space: nowrap;
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  .genre-chip:hover {
    background: var(--accent-soft);
    border-color: var(--accent);
  }

  .chip-count {
    font-size: 0.75rem;
  }
</style>
