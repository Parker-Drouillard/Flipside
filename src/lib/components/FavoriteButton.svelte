<script lang="ts">
  import Icon from '$lib/components/Icon.svelte';
  import { favorites, toggleFavorite } from '$lib/stores/favorites';

  let { id, size = 18 }: { id: string; size?: number } = $props();
  let isFav = $derived($favorites.has(id));
</script>

<button
  class="fav-btn {isFav ? 'fav-on' : ''}"
  onclick={(e) => { e.stopPropagation(); toggleFavorite(id); }}
  aria-pressed={isFav}
  aria-label={isFav ? 'Remove from liked songs' : 'Add to liked songs'}
  title={isFav ? 'Liked' : 'Like'}
>
  <Icon name={isFav ? 'heart' : 'heart-outline'} {size} />
</button>

<style>
  .fav-btn {
    background: none;
    border: none;
    cursor: pointer;
    color: var(--text-dim);
    padding: 0.2rem;
    display: inline-flex;
    transition: color 0.13s, transform 0.1s;
  }
  .fav-btn:hover { color: var(--text); }
  .fav-on { color: var(--danger); }
  .fav-btn:active { transform: scale(0.85); }
</style>
