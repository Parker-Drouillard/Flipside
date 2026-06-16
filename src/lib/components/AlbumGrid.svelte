<script lang="ts">
  let { albums } = $props();
</script>

<div class="grid">
  {#each albums as a (a.id)}
    <a href={`/album/${a.id}`} class="card">
      <img src={`/api/coverart/${a.coverArt ?? a.id}?size=300`} alt="" class="cover" loading="lazy" />
      <div class="title truncate">{a.name}</div>
      <div class="artist dim truncate">{a.artist ?? ''}</div>
    </a>
  {/each}
</div>

<style>
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    gap: 1rem;
  }
  .card {
    color: var(--text);
    text-decoration: none;
  }
  .cover {
    width: 100%;
    aspect-ratio: 1;
    object-fit: cover;
    border-radius: 10px;
    background: var(--surface);
  }
  .title {
    margin-top: 0.4rem;
    font-size: 0.9rem;
  }
  .artist {
    font-size: 0.8rem;
  }
</style>
