<script lang="ts">
  let { data } = $props();
</script>

<h1>Genres</h1>

{#if data.genres.length === 0}
  <p class="dim">No genres found.</p>
{:else}
  <div class="chips">
    {#each data.genres as g (g.value)}
      <a href={`/genre/${encodeURIComponent(g.value)}`} class="chip glass">
        <span class="name">{g.value}</span>
        <span class="count dim">{g.albumCount}</span>
      </a>
    {/each}
  </div>
{/if}

<style>
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
    margin-top: 1.25rem;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.45rem 0.85rem;
    color: var(--text);
    text-decoration: none;
    font-size: 0.9rem;
    transition: background 0.15s ease, border-color 0.15s ease;
  }
  .chip:hover {
    background: var(--surface-strong);
    border-color: var(--accent);
    color: var(--accent);
  }
  .name { font-weight: 550; }
  .count { font-size: 0.78rem; }
</style>
