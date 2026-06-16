<script lang="ts">
  import Icon from '$lib/components/Icon.svelte';
  import { player, toTrack } from '$lib/player/store';

  let { data } = $props();

  let loadingPlaylistId = $state<string | null>(null);

  async function playPlaylist(id: string) {
    if (loadingPlaylistId) return;
    loadingPlaylistId = id;
    try {
      const res = await fetch(`/api/playlists/${id}`);
      if (res.ok) {
        const pl = await res.json();
        const songs = pl.song ?? [];
        if (songs.length) player.playQueue(songs.map(toTrack), 0);
      }
    } finally {
      loadingPlaylistId = null;
    }
  }
</script>

<!-- Quick-resume: Stations row -->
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

<!-- Quick-resume: Recent playlists row -->
{#if data.recentPlaylists.length}
  <section class="section">
    <h2 class="section-heading">Recent playlists</h2>
    <div class="scroll-row playlist-row">
      {#each data.recentPlaylists as p (p.id)}
        <div class="playlist-card glass">
          <button
            class="playlist-play btn btn-icon btn-primary"
            onclick={() => playPlaylist(p.id)}
            disabled={loadingPlaylistId === p.id}
            aria-label={`Play ${p.name}`}
          >
            <Icon name="play" size={18} />
          </button>
          <a href={`/playlist/${p.id}`} class="playlist-name truncate">{p.name}</a>
          <span class="playlist-count dim">{p.songCount ?? 0} songs</span>
        </div>
      {/each}
    </div>
  </section>
{/if}

<!-- Category tiles grid -->
<section class="section">
  <h2 class="section-heading">Browse</h2>
  <div class="tiles">
    <a href="/albums" class="tile glass" style="--tint: var(--tint-albums);">
      <div class="tile-icon">
        <Icon name="note" size={40} />
      </div>
      <span class="tile-label">Albums</span>
    </a>
    <a href="/artists" class="tile glass" style="--tint: var(--tint-artists);">
      <div class="tile-icon">
        <Icon name="user" size={40} />
      </div>
      <span class="tile-label">Artists</span>
    </a>
    <a href="/playlists" class="tile glass" style="--tint: var(--tint-playlists);">
      <div class="tile-icon">
        <Icon name="plus" size={40} />
      </div>
      <span class="tile-label">Playlists</span>
    </a>
    <a href="/stations" class="tile glass" style="--tint: var(--tint-stations);">
      <div class="tile-icon">
        <Icon name="radio" size={40} />
      </div>
      <span class="tile-label">Stations</span>
    </a>
    <a href="/genres" class="tile glass" style="--tint: var(--tint-genres);">
      <div class="tile-icon">
        <Icon name="note" size={40} />
      </div>
      <span class="tile-label">Genres</span>
    </a>
    <a href="/upload" class="tile glass" style="--tint: var(--tint-upload);">
      <div class="tile-icon">
        <Icon name="download" size={40} />
      </div>
      <span class="tile-label">Upload</span>
    </a>
    <a href="/shared" class="tile glass" style="--tint: var(--tint-shared);">
      <div class="tile-icon">
        <Icon name="radio" size={40} />
      </div>
      <span class="tile-label">Shared pool</span>
    </a>
  </div>
</section>

<style>
  /* Per-category muted gradient tints — dark and tasteful, not neon */
  :root {
    --tint-albums:    rgba(122, 162, 255, 0.13);   /* muted indigo-blue */
    --tint-artists:   rgba(160, 130, 255, 0.13);   /* muted soft violet */
    --tint-playlists: rgba(80,  180, 160, 0.13);   /* muted teal */
    --tint-stations:  rgba(200, 130, 90,  0.13);   /* muted amber */
    --tint-genres:    rgba(100, 180, 120, 0.13);   /* muted sage */
    --tint-upload:    rgba(180, 120, 150, 0.13);   /* muted mauve */
    --tint-shared:    rgba(90,  160, 200, 0.13);   /* muted cyan-blue */
  }

  .section {
    margin-bottom: 2rem;
  }

  .section-heading {
    margin: 0 0 0.75rem;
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

  /* Station pills */
  .pill {
    flex-shrink: 0;
    scroll-snap-align: start;
    white-space: nowrap;
  }

  /* Playlist row */
  .playlist-row {
    align-items: stretch;
  }

  .playlist-card {
    flex-shrink: 0;
    scroll-snap-align: start;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.6rem 0.9rem 0.6rem 0.6rem;
    min-width: 190px;
    max-width: 240px;
  }

  .playlist-play {
    flex-shrink: 0;
  }

  .playlist-name {
    flex: 1;
    font-weight: 550;
    font-size: 0.9rem;
    min-width: 0;
    color: var(--text);
    text-decoration: none;
    transition: color 0.12s;
  }

  .playlist-name:hover {
    color: var(--accent);
  }

  .playlist-count {
    font-size: 0.78rem;
    white-space: nowrap;
    flex-shrink: 0;
  }

  /* Category tiles grid */
  .tiles {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 0.85rem;
  }

  @media (min-width: 900px) {
    .tiles {
      grid-template-columns: repeat(3, 1fr);
    }
  }

  .tile {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: flex-end;
    gap: 0.5rem;
    padding: 1.25rem 1.1rem 1.1rem;
    min-height: 108px;
    color: var(--text);
    text-decoration: none;
    overflow: hidden;
    transition: border-color 0.18s ease, background 0.18s ease;
  }

  /* Gradient tint overlay — per-tile via CSS var */
  .tile::before {
    content: '';
    position: absolute;
    inset: 0;
    background: var(--tint, transparent);
    border-radius: inherit;
    pointer-events: none;
    transition: opacity 0.18s ease;
  }

  .tile:hover {
    border-color: rgba(255, 255, 255, 0.22);
    background: var(--surface-strong);
  }

  .tile:hover::before {
    opacity: 1.4;
  }

  .tile-icon {
    position: relative;
    z-index: 1;
    opacity: 0.85;
    color: var(--text);
    transition: opacity 0.15s, color 0.15s;
    flex-shrink: 0;
  }

  .tile:hover .tile-icon {
    opacity: 1;
    color: var(--accent);
  }

  .tile-label {
    position: relative;
    z-index: 1;
    font-weight: 700;
    font-size: 1rem;
    letter-spacing: -0.01em;
  }
</style>
