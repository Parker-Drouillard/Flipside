<script lang="ts">
  import { player, toTrack } from '$lib/player/store';
  import Icon from '$lib/components/Icon.svelte';
  import FavoriteButton from '$lib/components/FavoriteButton.svelte';
  import AlbumRow from '$lib/components/AlbumRow.svelte';
  import JukeboxView from '$lib/components/JukeboxView.svelte';
  import SongRow from '$lib/components/SongRow.svelte';
  import { toast, toastError } from '$lib/components/toast';
  import { groupBy, density, type GroupBy, type Density } from '$lib/stores/viewPreferences';

  let { data } = $props();

  let query = $state('');
  let activeGenre = $state<string | null>(null);
  let activeUploader = $state<string | null>(null);
  let loadingPlay = $state(false);

  const cdSet = $derived(new Set<string>(data.cdAlbumIds));
  const albumUploaders = $derived(
    (data.albumUploaders ?? {}) as Record<string, string[]>
  );

  type AlbumT = { id: string; name?: string; artist?: string; genre?: string; coverArt?: string };
  type SongT = { id: string; title?: string; artist?: string; album?: string; coverArt?: string; genre?: string };

  // ── Songs view: lazily fetched flat deduped pool ─────────────────────────────
  let songs = $state<SongT[]>([]);
  let songsLoaded = $state(false);
  let songsLoading = $state(false);

  async function ensureSongs() {
    if (songsLoaded || songsLoading) return;
    songsLoading = true;
    try {
      const res = await fetch('/api/pool/tracks');
      if (res.ok) {
        const body = await res.json();
        songs = body.songs ?? [];
        songsLoaded = true;
      } else {
        toastError('Could not load songs.');
      }
    } catch {
      toastError('Could not load songs.');
    } finally {
      songsLoading = false;
    }
  }

  $effect(() => {
    if ($groupBy === 'songs') ensureSongs();
  });

  function matchesQuery(name: string | undefined, artist: string | undefined): boolean {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (name ?? '').toLowerCase().includes(q) || (artist ?? '').toLowerCase().includes(q);
  }

  const filteredAlbums = $derived(
    (data.albums as AlbumT[]).filter((a) => {
      if (activeGenre && a.genre !== activeGenre) return false;
      if ($groupBy === 'collections' && activeUploader) {
        const ups = albumUploaders[a.id] ?? [];
        if (!ups.includes(activeUploader)) return false;
      }
      return matchesQuery(a.name, a.artist);
    })
  );

  const filteredSongs = $derived(
    songs.filter((s) => {
      if (activeGenre && s.genre !== activeGenre) return false;
      return matchesQuery(s.title, s.artist);
    })
  );

  // Collections view: filtered albums grouped by uploader, uploader-sorted.
  const collectionGroups = $derived.by(() => {
    const groups = new Map<string, AlbumT[]>();
    for (const a of filteredAlbums) {
      const ups = albumUploaders[a.id] ?? ['(unknown)'];
      for (const u of ups) {
        if (activeUploader && u !== activeUploader) continue;
        let list = groups.get(u);
        if (!list) { list = []; groups.set(u, list); }
        list.push(a);
      }
    }
    return [...groups.entries()].sort((x, y) => x[0].localeCompare(y[0]));
  });

  async function playPool(shuffle: boolean) {
    if (loadingPlay) return;
    loadingPlay = true;
    try {
      const res = await fetch('/api/pool/tracks');
      if (!res.ok) { toastError('Could not load the pool.'); return; }
      const { songs: poolSongs } = await res.json();
      const tracks = (poolSongs ?? []).map(toTrack);
      if (!tracks.length) { toastError('Nothing to play yet.'); return; }
      if (shuffle) player.playQueueShuffled(tracks);
      else player.playQueue(tracks, 0);
    } catch {
      toastError('Could not load the pool.');
    } finally {
      loadingPlay = false;
    }
  }

  function playSong(s: SongT) {
    // Play the clicked song in the context of the currently-filtered song list.
    const list = filteredSongs;
    const idx = list.findIndex((x) => x.id === s.id);
    player.playQueue(list.map(toTrack), idx < 0 ? 0 : idx);
  }

  // Quick-add a single album (used by large cards).
  async function addAlbum(e: MouseEvent, id: string) {
    e.preventDefault();
    e.stopPropagation();
    try {
      const res = await fetch('/api/pool/claim-album', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ albumId: id })
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        let msg = `Added ${body.claimed ?? 0} to your library`;
        if (body.skipped) msg += `, ${body.skipped} already there`;
        if (body.failed) msg += `, ${body.failed} failed`;
        toast(msg + '.');
      } else {
        toastError(body.message ?? 'Could not add album.');
      }
    } catch { toastError('Could not add album.'); }
  }

  const GROUP_OPTS: { value: GroupBy; label: string }[] = [
    { value: 'albums', label: 'Albums' },
    { value: 'songs', label: 'Songs' },
    { value: 'collections', label: 'Collections' }
  ];
  const DENSITY_OPTS: { value: Density; label: string; icon: string }[] = [
    { value: 'large', label: 'Large', icon: 'grid' },
    { value: 'compact', label: 'Compact', icon: 'rows' },
    { value: 'text', label: 'Text', icon: 'list' },
    { value: 'jukebox', label: 'Jukebox', icon: 'cards' }
  ];

  const densityOpt = $derived(DENSITY_OPTS.find((o) => o.value === $density) ?? DENSITY_OPTS[0]);

  /** Cycle density Large → Compact → Text → Large. */
  function cycleDensity() {
    const i = DENSITY_OPTS.findIndex((o) => o.value === $density);
    $density = DENSITY_OPTS[(i + 1) % DENSITY_OPTS.length].value;
  }

  // ── Filter popover ───────────────────────────────────────────────────────────
  let filterOpen = $state(false);

  const hasActiveFilter = $derived(
    activeGenre !== null || ($groupBy === 'collections' && activeUploader !== null)
  );

  function toggleFilter() { filterOpen = !filterOpen; }
  function closeFilter() { filterOpen = false; }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') closeFilter();
  }

  // SvelteKit snapshot: preserve this browse view (search/filter + scroll) across
  // back/forward navigation so returning to the pool lands where you left off.
  // SvelteKit also restores window scroll by default; we additionally re-apply it
  // after the DOM updates in case filter state changes the page height.
  export const snapshot = {
    capture: () => ({
      query,
      activeGenre,
      activeUploader,
      scrollY: typeof window !== 'undefined' ? window.scrollY : 0
    }),
    restore: (v: { query: string; activeGenre: string | null; activeUploader: string | null; scrollY: number }) => {
      query = v.query ?? '';
      activeGenre = v.activeGenre ?? null;
      activeUploader = v.activeUploader ?? null;
      if (typeof window !== 'undefined' && typeof v.scrollY === 'number') {
        requestAnimationFrame(() => window.scrollTo(0, v.scrollY));
      }
    }
  };
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div class="head">
  <h1>Shared pool</h1>
</div>

<!-- Row 1: segmented view tabs + play/shuffle actions -->
<div class="tabbar">
  <div class="tabs glass" role="tablist" aria-label="View">
    {#each GROUP_OPTS as o (o.value)}
      <button
        class="tab"
        class:active={$groupBy === o.value}
        role="tab"
        aria-selected={$groupBy === o.value}
        onclick={() => ($groupBy = o.value)}
      >{o.label}</button>
    {/each}
  </div>
  <div class="actions">
    <button class="btn btn-primary" disabled={loadingPlay || !data.albums.length} onclick={() => playPool(false)} aria-label="Play all">
      <Icon name="play" size={16} /> <span class="btn-text">Play all</span>
    </button>
    <button class="btn" disabled={loadingPlay || !data.albums.length} onclick={() => playPool(true)} aria-label="Shuffle">
      <Icon name="shuffle" size={16} /> <span class="btn-text">Shuffle</span>
    </button>
  </div>
</div>

<!-- Row 2: slim toolbar — search + filter + density -->
<div class="toolbar">
  <div class="search glass">
    <Icon name="search" size={16} />
    <input placeholder="Search the pool" bind:value={query} aria-label="Search the shared pool" />
  </div>

  <div class="filter-wrap">
    <button
      class="btn icon-btn"
      class:active={hasActiveFilter}
      onclick={toggleFilter}
      aria-expanded={filterOpen}
      aria-haspopup="dialog"
      aria-label={hasActiveFilter ? 'Filters (active)' : 'Filters'}
      title="Filters"
    >
      <Icon name="filter" size={16} />
      <span class="filter-label">Filter</span>
      {#if hasActiveFilter}<span class="dot" aria-hidden="true"></span>{/if}
    </button>

    {#if filterOpen}
      <div class="filter-popover glass-solid" role="dialog" aria-label="Filters">
        {#if data.genres.length}
          <div class="pop-section">
            <span class="pop-label dim">Genre</span>
            <div class="chips">
              <button class="chip glass" class:active={activeGenre === null} onclick={() => (activeGenre = null)}>All genres</button>
              {#each data.genres as g (g)}
                <button class="chip glass" class:active={activeGenre === g} onclick={() => (activeGenre = g)}>{g}</button>
              {/each}
            </div>
          </div>
        {/if}
        {#if $groupBy === 'collections' && data.uploaders.length}
          <div class="pop-section">
            <span class="pop-label dim">Uploader</span>
            <div class="chips">
              <button class="chip glass" class:active={activeUploader === null} onclick={() => (activeUploader = null)}>All collections</button>
              {#each data.uploaders as u (u)}
                <button class="chip glass" class:active={activeUploader === u} onclick={() => (activeUploader = u)}>{u}</button>
              {/each}
            </div>
          </div>
        {/if}
        {#if !data.genres.length && !($groupBy === 'collections' && data.uploaders.length)}
          <p class="dim pop-empty">No filters available.</p>
        {/if}
      </div>
    {/if}
  </div>

  <button
    class="btn icon-btn"
    onclick={cycleDensity}
    aria-label={`Density: ${densityOpt.label} (click to change)`}
    title={`Density: ${densityOpt.label}`}
  >
    <Icon name={densityOpt.icon} size={16} />
    <span class="density-label">{densityOpt.label}</span>
  </button>
</div>

<!-- Click-outside overlay for the filter popover -->
{#if filterOpen}
  <div class="filter-overlay" onclick={closeFilter} aria-hidden="true"></div>
{/if}

<!-- ── Albums view ─────────────────────────────────────────────────────────── -->
{#if $groupBy === 'albums'}
  {#if filteredAlbums.length === 0}
    <p class="dim empty">{data.albums.length ? 'No albums match your filter.' : 'No music in the shared pool yet.'}</p>
  {:else if $density === 'large'}
    <div class="grid">
      {#each filteredAlbums as a (a.id)}
        {@render largeCard(a)}
      {/each}
    </div>
  {:else if $density === 'compact'}
    <div class="rows">
      {#each filteredAlbums as a (a.id)}
        <AlbumRow album={a} />
      {/each}
    </div>
  {:else if $density === 'jukebox'}
    <JukeboxView albums={filteredAlbums} />
  {:else}
    <ul class="text-list">
      {#each filteredAlbums as a (a.id)}
        <li><a href={`/album/${a.id}`} class="text-link"><span class="truncate">{a.name}</span><span class="dim truncate"> — {a.artist ?? ''}</span></a></li>
      {/each}
    </ul>
  {/if}

<!-- ── Songs view ──────────────────────────────────────────────────────────── -->
{:else if $groupBy === 'songs'}
  {#if songsLoading && !songsLoaded}
    <p class="dim empty">Loading songs…</p>
  {:else if filteredSongs.length === 0}
    <p class="dim empty">{songs.length ? 'No songs match your filter.' : 'No music in the shared pool yet.'}</p>
  {:else if $density === 'text'}
    <div class="rows">
      {#each filteredSongs as s (s.id)}
        <SongRow song={s} showArt={false} onplay={() => playSong(s)} />
      {/each}
    </div>
  {:else}
    <div class="rows">
      {#each filteredSongs as s (s.id)}
        <SongRow song={s} showArt={true} onplay={() => playSong(s)} />
      {/each}
    </div>
  {/if}

<!-- ── Collections view ────────────────────────────────────────────────────── -->
{:else}
  {#if collectionGroups.length === 0}
    <p class="dim empty">{data.albums.length ? 'No albums match your filter.' : 'No music in the shared pool yet.'}</p>
  {:else}
    {#each collectionGroups as [uploader, albums] (uploader)}
      <h2 class="section">{uploader}</h2>
      {#if $density === 'large'}
        <div class="grid">
          {#each albums as a (a.id)}
            {@render largeCard(a)}
          {/each}
        </div>
      {:else if $density === 'compact'}
        <div class="rows">
          {#each albums as a (a.id)}
            <AlbumRow album={a} />
          {/each}
        </div>
      {:else if $density === 'jukebox'}
        <JukeboxView {albums} />
      {:else}
        <ul class="text-list">
          {#each albums as a (a.id)}
            <li><a href={`/album/${a.id}`} class="text-link"><span class="truncate">{a.name}</span><span class="dim truncate"> — {a.artist ?? ''}</span></a></li>
          {/each}
        </ul>
      {/if}
    {/each}
  {/if}
{/if}

{#snippet largeCard(a: AlbumT)}
  <a href={`/album/${a.id}`} class="card">
    <div class="cover-wrap">
      <img src={`/api/coverart/${a.coverArt ?? a.id}?size=300`} alt="" class="cover" loading="lazy" />
      {#if cdSet.has(a.id)}<span class="cd-badge">CD</span>{/if}
      <div class="overlay">
        <button class="ov-btn" onclick={(e) => addAlbum(e, a.id)} aria-label="Add album to your library" title="Add to library">
          <Icon name="plus" size={16} />
        </button>
        <FavoriteButton id={a.id} size={16} />
      </div>
    </div>
    <div class="title truncate">{a.name}</div>
    <div class="artist dim truncate">{a.artist ?? ''}</div>
  </a>
{/snippet}

<style>
  .head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
  .head h1 { margin: 0; }

  /* Row 1: segmented tabs + actions */
  .tabbar { display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap; margin-bottom: 0.75rem; }
  .tabs { display: inline-flex; padding: 0.25rem; gap: 0.2rem; border-radius: var(--radius); }
  .tab {
    padding: 0.4rem 0.9rem; font-size: 0.85rem; font-weight: 600; cursor: pointer;
    color: var(--text-dim); background: none; border: none; border-radius: calc(var(--radius) - 0.25rem);
    transition: color 0.12s, background 0.12s;
  }
  .tab:hover { color: var(--text); }
  .tab.active { color: var(--text); background: var(--surface-strong); }
  .actions { display: flex; gap: 0.5rem; }

  /* Row 2: slim toolbar */
  .toolbar { display: flex; align-items: stretch; gap: 0.5rem; margin-bottom: 1.25rem; }
  .search { display: flex; align-items: center; gap: 0.5rem; padding: 0.5rem 0.85rem; color: var(--text-dim); flex: 1; min-width: 0; }
  .search input { flex: 1; min-width: 0; background: none; border: none; color: var(--text); font: inherit; outline: none; }

  .icon-btn { display: inline-flex; align-items: center; gap: 0.4rem; padding: 0.45rem 0.75rem; white-space: nowrap; }
  .icon-btn.active { border-color: var(--accent); color: var(--accent); }

  .filter-wrap { position: relative; }
  .dot {
    width: 7px; height: 7px; border-radius: 50%; background: var(--accent);
    display: inline-block; margin-left: 0.1rem;
  }
  .filter-popover {
    position: absolute; top: calc(100% + 0.4rem); right: 0; z-index: 20;
    min-width: 240px; max-width: min(90vw, 360px);
    max-height: 60vh; overflow-y: auto;
    padding: 0.85rem; border-radius: var(--radius);
    display: flex; flex-direction: column; gap: 0.85rem;
  }
  .pop-section { display: flex; flex-direction: column; gap: 0.5rem; }
  .pop-label { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; }
  .pop-empty { margin: 0; font-size: 0.85rem; }
  .filter-overlay { position: fixed; inset: 0; z-index: 15; }

  .chips { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .chip { padding: 0.35rem 0.85rem; font-size: 0.85rem; font-weight: 550; cursor: pointer; color: var(--text); background: none; border: none; }
  .chip:hover { color: var(--accent); }
  .chip.active { border-color: var(--accent); color: var(--accent); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 1rem; margin-bottom: 1.5rem; }
  .rows { display: flex; flex-direction: column; gap: 0.4rem; margin-bottom: 1.5rem; }
  .card { color: var(--text); text-decoration: none; }
  .cover-wrap { position: relative; }
  .cover { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 10px; background: var(--surface); }
  .cd-badge {
    position: absolute; top: 0.4rem; right: 0.4rem;
    padding: 0.1rem 0.4rem; font-size: 0.65rem; font-weight: 700; letter-spacing: 0.04em;
    color: #fff; background: rgba(0,0,0,0.6); border-radius: 6px; backdrop-filter: blur(4px);
  }
  .overlay {
    position: absolute; top: 0.4rem; left: 0.4rem;
    display: flex; align-items: center; gap: 0.1rem;
    padding: 0.1rem 0.2rem;
    background: rgba(0,0,0,0.55); border-radius: 8px; backdrop-filter: blur(4px);
    opacity: 0; transition: opacity 0.13s;
  }
  .card:hover .overlay, .card:focus-within .overlay { opacity: 1; }
  .ov-btn {
    background: none; border: none; cursor: pointer; color: #fff;
    padding: 0.2rem; display: inline-flex; transition: transform 0.1s;
  }
  .ov-btn:active { transform: scale(0.85); }
  /* On touch devices (no hover), keep overlay actions visible + tappable. */
  @media (hover: none) {
    .overlay { opacity: 1; }
  }
  .title { margin-top: 0.4rem; font-size: 0.9rem; }
  .artist { font-size: 0.8rem; }
  .section { margin: 0.5rem 0 0.75rem; font-size: 1.05rem; }
  .text-list { list-style: none; padding: 0; margin: 0 0 1.5rem; }
  .text-list li { padding: 0.4rem 0.5rem; border-bottom: 1px solid var(--border); }
  .text-link { color: var(--text); text-decoration: none; display: flex; min-width: 0; }
  .text-link:hover { color: var(--accent); }
  .empty { text-align: center; margin-top: 2rem; }

  @media (max-width: 640px) {
    /* Tabs go full-width above the compact action buttons. */
    .tabbar { gap: 0.5rem; }
    .tabs { display: flex; width: 100%; }
    .tab { flex: 1; text-align: center; }
    .actions { width: 100%; }
    .actions .btn { flex: 1; justify-content: center; }

    /* Collapse filter/density labels to icon-only buttons. */
    .filter-label,
    .density-label { display: none; }
    .icon-btn { padding: 0.5rem 0.65rem; }

    /* Filter popover becomes a bottom sheet on small screens. */
    .filter-popover {
      position: fixed; top: auto; bottom: 0.5rem; left: 0.5rem; right: 0.5rem;
      max-width: none; max-height: 70vh;
    }
  }
</style>
