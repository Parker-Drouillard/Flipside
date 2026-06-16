<script lang="ts">
  import AlbumGrid from '$lib/components/AlbumGrid.svelte';
  let { data } = $props();

  // Mutable client-side list — seeded from server load, extended by "Load more".
  let albums = $state<typeof data.albums>([]);
  let loading = $state(false);
  let done = $state(false);

  $effect(() => {
    // Sync from server whenever the server data changes (first load + different genre nav).
    albums = data.albums;
    done = data.albums.length < 40;
  });

  async function loadMore() {
    if (loading || done) return;
    loading = true;
    const res = await fetch(
      `/api/library/albums?type=byGenre&genre=${encodeURIComponent(data.genre)}&offset=${albums.length}`
    );
    if (res.ok) {
      const page = await res.json();
      albums = [...albums, ...page];
      if (page.length < 40) done = true;
    }
    loading = false;
  }
</script>

<a href="/genres" class="back dim">Genres</a>
<h1>{data.genre}</h1>

{#if albums.length === 0}
  <p class="dim">No albums for this genre.</p>
{:else}
  <AlbumGrid {albums} />

  {#if !done}
    <div class="more-row">
      <button class="btn" onclick={loadMore} disabled={loading}>
        {loading ? 'Loading…' : 'Load more'}
      </button>
    </div>
  {/if}
{/if}

<style>
  .back {
    display: inline-block;
    font-size: 0.88rem;
    margin-bottom: 0.25rem;
  }
  .back:hover { color: var(--accent); }
  .more-row {
    display: flex;
    justify-content: center;
    margin-top: 2rem;
  }
</style>
