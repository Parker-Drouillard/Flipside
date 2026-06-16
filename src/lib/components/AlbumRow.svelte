<script lang="ts">
  import Icon from '$lib/components/Icon.svelte';
  import FavoriteButton from '$lib/components/FavoriteButton.svelte';
  import { toast, toastError } from '$lib/components/toast';

  let { album }: { album: { id: string; name?: string; artist?: string; coverArt?: string } } = $props();

  let adding = $state(false);

  async function quickAdd(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (adding) return;
    adding = true;
    try {
      const res = await fetch('/api/pool/claim-album', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ albumId: album.id })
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
    } catch {
      toastError('Could not add album.');
    } finally {
      adding = false;
    }
  }
</script>

<a href={`/album/${album.id}`} class="row glass">
  <img src={`/api/coverart/${album.coverArt ?? album.id}?size=80`} alt="" class="cover" loading="lazy" />
  <div class="meta">
    <div class="title truncate">{album.name}</div>
    <div class="artist dim truncate">{album.artist ?? ''}</div>
  </div>
  <div class="actions">
    <button class="icon-btn" onclick={quickAdd} disabled={adding} aria-label="Add album to your library" title="Add to library">
      <Icon name="plus" size={18} />
    </button>
    <FavoriteButton id={album.id} size={18} />
  </div>
</a>

<style>
  .row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.5rem 0.65rem;
    color: var(--text);
    text-decoration: none;
  }
  .cover { width: 48px; height: 48px; border-radius: 6px; object-fit: cover; background: var(--surface); flex-shrink: 0; }
  .meta { flex: 1; min-width: 0; }
  .title { font-size: 0.92rem; }
  .artist { font-size: 0.8rem; }
  .actions { display: flex; align-items: center; gap: 0.25rem; flex-shrink: 0; }
  .icon-btn {
    background: none; border: none; cursor: pointer; color: var(--text-dim);
    padding: 0.2rem; display: inline-flex; transition: color 0.13s, transform 0.1s;
  }
  .icon-btn:hover { color: var(--accent); }
  .icon-btn:active { transform: scale(0.85); }
  .icon-btn:disabled { opacity: 0.5; cursor: default; }
</style>
