<script lang="ts">
  import AlbumGrid from '$lib/components/AlbumGrid.svelte';

  let { data } = $props();
  let query = $state('');

  let filtered = $derived(
    data.albums.filter((a: { name?: string; artist?: string }) => {
      const q = query.trim().toLowerCase();
      if (!q) return true;
      return (a.name ?? '').toLowerCase().includes(q) || (a.artist ?? '').toLowerCase().includes(q);
    })
  );
</script>

<h1>Library</h1>
<p class="dim" style="margin-top:-0.5rem">Everything in your personal library.</p>

<div class="search glass">
  <input placeholder="Search your library" bind:value={query} aria-label="Search your library" />
</div>

{#if filtered.length === 0}
  <p class="dim" style="text-align:center;margin-top:2rem">
    {data.albums.length ? 'No albums match.' : 'Your library is empty — upload some music to get started.'}
  </p>
{:else}
  <AlbumGrid albums={filtered} />
{/if}

<style>
  .search { padding: 0.5rem 0.85rem; margin: 1rem 0; }
  .search input { width: 100%; background: none; border: none; color: var(--text); font: inherit; outline: none; }
</style>
