<script lang="ts">
  import Icon from '$lib/components/Icon.svelte';
  import FavoriteButton from '$lib/components/FavoriteButton.svelte';
  import { toast, toastError } from '$lib/components/toast';

  let {
    song,
    showArt = true,
    onplay
  }: {
    song: { id: string; title?: string; artist?: string; album?: string; coverArt?: string };
    showArt?: boolean;
    onplay?: () => void;
  } = $props();

  let adding = $state(false);

  async function quickAdd(e: MouseEvent) {
    e.stopPropagation();
    if (adding) return;
    adding = true;
    try {
      const res = await fetch('/api/pool/claim', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trackId: song.id })
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) toast('Added to your library.');
      else toastError(body.message ?? 'Could not add to library.');
    } catch {
      toastError('Could not add to library.');
    } finally {
      adding = false;
    }
  }

  function play() { onplay?.(); }
</script>

<div class="row" class:text={!showArt}>
  <button class="main" onclick={play} aria-label={`Play ${song.title ?? 'track'}`}>
    {#if showArt}
      <img src={`/api/coverart/${song.coverArt ?? song.id}?size=80`} alt="" class="cover" loading="lazy" />
    {/if}
    <span class="meta">
      <span class="title truncate">{song.title ?? 'Unknown'}</span>
      <span class="sub dim truncate">{song.artist ?? ''}{song.album ? ` · ${song.album}` : ''}</span>
    </span>
  </button>
  <div class="actions">
    <button class="icon-btn" onclick={quickAdd} disabled={adding} aria-label="Add to your library" title="Add to library">
      <Icon name="plus" size={18} />
    </button>
    <FavoriteButton id={song.id} size={18} />
  </div>
</div>

<style>
  .row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.4rem 0.5rem;
    border-bottom: 1px solid var(--border);
  }
  .main {
    flex: 1; min-width: 0;
    display: flex; align-items: center; gap: 0.65rem;
    background: none; border: none; cursor: pointer; color: var(--text);
    text-align: left; font: inherit; padding: 0.15rem;
  }
  .main:hover .title { color: var(--accent); }
  .cover { width: 44px; height: 44px; border-radius: 6px; object-fit: cover; background: var(--surface); flex-shrink: 0; }
  .meta { display: flex; flex-direction: column; min-width: 0; }
  .title { font-size: 0.92rem; }
  .sub { font-size: 0.8rem; }
  .row.text { padding: 0.3rem 0.5rem; }
  .actions { display: flex; align-items: center; gap: 0.25rem; flex-shrink: 0; }
  .icon-btn {
    background: none; border: none; cursor: pointer; color: var(--text-dim);
    padding: 0.2rem; display: inline-flex; transition: color 0.13s, transform 0.1s;
  }
  .icon-btn:hover { color: var(--accent); }
  .icon-btn:active { transform: scale(0.85); }
  .icon-btn:disabled { opacity: 0.5; cursor: default; }
</style>
