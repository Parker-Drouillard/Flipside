<script lang="ts">
  import { goto, invalidateAll } from '$app/navigation';
  import { player } from '$lib/player/store';
  import Icon from '$lib/components/Icon.svelte';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  // ── Density toggle ──────────────────────────────────────────────────────────
  type Density = 'text' | 'compact' | 'cozy';
  const DENSITIES: Density[] = ['text', 'compact', 'cozy'];
  const DENSITY_LABELS: Record<Density, string> = { text: 'Text', compact: 'Compact', cozy: 'Cozy' };

  function readDensity(): Density {
    if (typeof localStorage === 'undefined') return 'compact';
    const v = localStorage.getItem('stationListDensity');
    return (DENSITIES.includes(v as Density) ? v : 'compact') as Density;
  }

  let density = $state<Density>('compact');
  $effect(() => { density = readDensity(); });

  function setDensity(d: Density) {
    density = d;
    localStorage.setItem('stationListDensity', d);
  }

  // ── Three-dot menu ───────────────────────────────────────────────────────────
  let menuOpen = $state(false);
  let renaming = $state(false);
  let renameName = $state(data.station.name);
  let menuAnchor = $state<HTMLElement | null>(null);

  function openMenu(e: MouseEvent) {
    menuOpen = true;
    renameName = data.station.name;
  }

  function closeMenu() {
    menuOpen = false;
    renaming = false;
  }

  function handleMenuKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') closeMenu();
  }

  function handleOutsideClick(e: MouseEvent) {
    if (menuOpen && menuAnchor && !menuAnchor.contains(e.target as Node)) {
      closeMenu();
    }
  }

  async function submitRename(e: SubmitEvent) {
    e.preventDefault();
    const name = renameName.trim();
    if (!name) return;
    await fetch(`/api/stations/${data.station.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name })
    });
    closeMenu();
    await invalidateAll();
  }

  async function deleteStation() {
    if (!confirm(`Delete station "${data.station.name}" and all its feedback?`)) return;
    await fetch(`/api/stations/${data.station.id}`, { method: 'DELETE' });
    goto('/stations');
  }

  // ── Temperature/Variety ──────────────────────────────────────────────────────
  let temperature = $state(data.station.temperature);

  async function onTemperatureChange(e: Event) {
    const v = Number((e.target as HTMLInputElement).value);
    temperature = v;
    await fetch(`/api/stations/${data.station.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ temperature: v })
    });
  }

  // ── Derived vote lists ───────────────────────────────────────────────────────
  const liked = $derived(data.votes.filter((v) => v.likes > 0));
  const disliked = $derived(data.votes.filter((v) => v.dislikes > 0 && v.likes === 0));

  // thumbnail size per density
  const thumbSize: Record<Density, number> = { text: 0, compact: 28, cozy: 56 };
</script>

<svelte:window onkeydown={handleMenuKeydown} onclick={handleOutsideClick} />

<div class="page">
  <!-- Header row -->
  <div class="header">
    <div class="header-left">
      <h1 class="station-name">{data.station.name}</h1>
      <button class="btn btn-primary play-btn" onclick={() => player.startStation({ id: data.station.id, name: data.station.name })}>
        <Icon name="play" size={16} /> Play
      </button>
    </div>

    <!-- Three-dot menu -->
    <div class="menu-wrap" bind:this={menuAnchor}>
      <button class="btn btn-icon menu-trigger" onclick={openMenu} aria-label="Station options" aria-expanded={menuOpen}>
        <Icon name="more" size={20} />
      </button>

      {#if menuOpen}
        <div class="popover glass-solid" role="menu">
          {#if renaming}
            <form class="rename-form" onsubmit={submitRename}>
              <input class="input rename-input" bind:value={renameName} maxlength="80" placeholder="Station name" autofocus />
              <div class="rename-actions">
                <button class="btn btn-primary" type="submit">Save</button>
                <button class="btn" type="button" onclick={() => (renaming = false)}>Cancel</button>
              </div>
            </form>
          {:else}
            <button class="menu-item" role="menuitem" onclick={() => (renaming = true)}>Rename</button>
            <button class="menu-item menu-item-danger" role="menuitem" onclick={deleteStation}>Delete</button>
          {/if}
        </div>
      {/if}
    </div>
  </div>

  <!-- Variety control -->
  <section class="glass variety-card">
    <div class="variety-header">
      <span class="variety-label">Variety</span>
      <span class="dim variety-hint">Low = lean on what this station has learned. High = explore the library.</span>
    </div>
    <div class="variety-row">
      <span class="dim variety-end">favorites</span>
      <input
        class="variety-slider"
        type="range"
        min="0.1"
        max="1.5"
        step="0.05"
        value={temperature}
        onchange={onTemperatureChange}
        aria-label="Variety"
      />
      <span class="dim variety-end">discovery</span>
    </div>
  </section>

  <!-- Density toggle -->
  <div class="density-toggle" role="group" aria-label="Display density">
    {#each DENSITIES as d}
      <button
        class="btn density-btn {density === d ? 'btn-active' : ''}"
        onclick={() => setDensity(d)}
        aria-pressed={density === d}
      >{DENSITY_LABELS[d]}</button>
    {/each}
  </div>

  <!-- Liked section -->
  <section class="vote-section">
    <div class="vote-section-header">
      <h2 class="section-title">Liked</h2>
      <span class="chip">{liked.length}</span>
    </div>
    {#if liked.length === 0}
      <p class="dim empty-state">No liked tracks yet — like songs while the station plays.</p>
    {:else}
      <ul class="vote-list">
        {#each liked as row (row.track_id)}
          <li class="vote-row density-{density}">
            {#if density !== 'text'}
              <img
                class="thumb"
                src="/api/coverart/{row.track_id}?size=96"
                alt=""
                style="width:{thumbSize[density]}px;height:{thumbSize[density]}px"
              />
            {/if}
            <div class="vote-meta">
              <span class="vote-title truncate">{row.title ?? row.track_id}</span>
              {#if density === 'cozy'}
                <span class="dim vote-artist truncate">{row.artist ?? ''}</span>
              {/if}
            </div>
            <span class="chip chip-like" title="Likes">&times;{row.likes}</span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <!-- Disliked section -->
  <section class="vote-section">
    <div class="vote-section-header">
      <h2 class="section-title">Disliked</h2>
      <span class="chip">{disliked.length}</span>
    </div>
    {#if disliked.length === 0}
      <p class="dim empty-state">No disliked tracks yet.</p>
    {:else}
      <ul class="vote-list">
        {#each disliked as row (row.track_id)}
          <li class="vote-row density-{density}">
            {#if density !== 'text'}
              <img
                class="thumb"
                src="/api/coverart/{row.track_id}?size=96"
                alt=""
                style="width:{thumbSize[density]}px;height:{thumbSize[density]}px"
              />
            {/if}
            <div class="vote-meta">
              <span class="vote-title truncate">{row.title ?? row.track_id}</span>
              {#if density === 'cozy'}
                <span class="dim vote-artist truncate">{row.artist ?? ''}</span>
              {/if}
            </div>
            <span class="chip chip-dislike" title="Dislikes">&times;{row.dislikes}</span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</div>

<style>
  .page { max-width: 36rem; padding-bottom: 2rem; }

  /* Header */
  .header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 1.25rem; gap: 1rem; }
  .header-left { display: flex; align-items: center; gap: 0.75rem; min-width: 0; }
  .station-name { margin: 0; font-size: 1.5rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .play-btn { flex-shrink: 0; }

  /* Three-dot menu */
  .menu-wrap { position: relative; flex-shrink: 0; }
  .popover {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    min-width: 150px;
    padding: 0.4rem;
    z-index: 10;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }
  .menu-item {
    display: block;
    width: 100%;
    padding: 0.55rem 0.9rem;
    background: none;
    border: none;
    border-radius: 8px;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .menu-item:hover { background: var(--surface-strong); }
  .menu-item-danger:hover { color: var(--danger); }
  .rename-form { display: flex; flex-direction: column; gap: 0.5rem; padding: 0.4rem; }
  .rename-input { min-width: 0; }
  .rename-actions { display: flex; gap: 0.4rem; }

  /* Variety */
  .variety-card { padding: 1rem 1.25rem; margin-bottom: 1rem; }
  .variety-header { display: flex; align-items: baseline; gap: 0.75rem; margin-bottom: 0.6rem; flex-wrap: wrap; }
  .variety-label { font-weight: 600; }
  .variety-hint { font-size: 0.8rem; }
  .variety-row { display: flex; align-items: center; gap: 0.6rem; }
  .variety-end { font-size: 0.8rem; white-space: nowrap; }
  .variety-slider { flex: 1; accent-color: var(--accent); }

  /* Density toggle */
  .density-toggle { display: flex; gap: 0.4rem; margin-bottom: 1.25rem; }
  .density-btn { padding: 0.35rem 0.85rem; font-size: 0.85rem; }

  /* Vote sections */
  .vote-section { margin-bottom: 1.5rem; }
  .vote-section-header { display: flex; align-items: center; gap: 0.6rem; margin-bottom: 0.6rem; }
  .section-title { margin: 0; font-size: 1.1rem; }
  .empty-state { margin: 0.5rem 0; font-size: 0.9rem; }

  .vote-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.4rem; }

  .vote-row {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    padding: 0.45rem 0.65rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
  }

  .thumb {
    border-radius: 5px;
    background: var(--surface-strong);
    object-fit: cover;
    flex-shrink: 0;
  }

  .vote-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .vote-title { font-size: 0.9rem; font-weight: 500; }
  .vote-artist { font-size: 0.8rem; }

  /* Chips */
  .chip {
    display: inline-flex;
    align-items: center;
    padding: 0.15rem 0.55rem;
    border-radius: 999px;
    font-size: 0.75rem;
    font-weight: 600;
    background: var(--surface-strong);
    border: 1px solid var(--border);
    flex-shrink: 0;
  }
  .chip-like { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }
  .chip-dislike { color: var(--danger); border-color: var(--danger); background: rgba(255,122,122,0.12); }
</style>
