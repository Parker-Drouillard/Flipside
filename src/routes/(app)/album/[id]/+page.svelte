<script lang="ts">
  import { player, toTrack } from '$lib/player/store';
  import Icon from '$lib/components/Icon.svelte';
  import NowPlayingMark from '$lib/components/NowPlayingMark.svelte';
  import SongActions from '$lib/components/SongActions.svelte';
  import FavoriteButton from '$lib/components/FavoriteButton.svelte';
  import ReportProblemModal from '$lib/components/ReportProblemModal.svelte';
  import { toast, toastError } from '$lib/components/toast';
  import { page } from '$app/state';
  import { swipe, swipeHandler, type SwipeActionKey } from '$lib/actions/swipe';
  import { toggleFavorite } from '$lib/stores/favorites';
  import { dedupeSongs } from '$lib/dedupe';
  let { data } = $props();
  // Collapse duplicate tracks (e.g. two quality copies) to the highest-quality
  // copy. Everything below — rendering, play/queue, playlist add, share count —
  // derives from this deduped list.
  const songs = $derived(dedupeSongs(data.album.song ?? []));
  const tracks = $derived(songs.map(toTrack));

  // Configurable swipe gesture: each direction can run its own action (settings
  // come from the app layout load).
  const swipeEnabled = $derived(Boolean((page.data as { swipeEnabled?: boolean }).swipeEnabled));
  const swipeLeftAction = $derived(((page.data as { swipeLeftAction?: string }).swipeLeftAction ?? 'none') as SwipeActionKey);
  const swipeRightAction = $derived(((page.data as { swipeRightAction?: string }).swipeRightAction ?? 'none') as SwipeActionKey);

  // Build the per-row handlers from a track context, shared via swipeHandler so
  // the action keys map to the same behaviours everywhere.
  function swipeHandlers(s: { id: string }) {
    return {
      add_library: () => claimToLibrary(s),
      favorite: () => { toggleFavorite(s.id); toast('Liked'); },
      queue: () => { player.append(toTrack(s)); toast('Added to queue'); }
    };
  }
  async function claimToLibrary(s: { id: string }) {
    try {
      const res = await fetch('/api/pool/claim', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trackId: s.id })
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) toast('Added to your library.');
      else toastError(body.message ?? 'Could not add to library.');
    } catch { toastError('Could not add to library.'); }
  }

  // ── Header three-dot menu ─────────────────────────────────────────────────
  let menuOpen = $state(false);
  let menuAnchor = $state<HTMLElement | null>(null);
  let sharing = $state(false);

  // "Report a problem" — only offered when the feedback pipeline is enabled.
  const feedbackEnabled = $derived(Boolean((page.data as { feedbackEnabled?: boolean }).feedbackEnabled));
  let reportOpen = $state(false);

  // Add-album-to-playlist sub-flow
  let plSubmenu = $state(false);
  let playlists = $state<Array<{ id: string; name: string }>>([]);
  let plError = $state(false);
  let newPlName = $state('');
  let addingPl = $state(false);

  function closeMenu() { menuOpen = false; plSubmenu = false; newPlName = ''; }

  async function openPlaylistPicker() {
    plSubmenu = true;
    plError = false;
    try {
      const res = await fetch('/api/playlists');
      playlists = res.ok ? await res.json() : [];
      if (!res.ok) plError = true;
    } catch {
      plError = true;
      playlists = [];
    }
  }

  async function addAlbumToPlaylist(playlistId: string, playlistName: string) {
    if (addingPl) return;
    addingPl = true;
    const trackIds = songs.map((s: { id: string }) => s.id);
    try {
      const res = await fetch(`/api/playlists/${playlistId}/tracks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trackIds })
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) toast(`Added ${body.added ?? trackIds.length} to "${playlistName}".`);
      else toastError(body.message ?? 'Could not add to playlist.');
    } catch {
      toastError('Could not add to playlist.');
    } finally {
      addingPl = false;
      closeMenu();
    }
  }

  async function createAndAddAlbum() {
    const name = newPlName.trim().slice(0, 80);
    if (!name || addingPl) return;
    addingPl = true;
    try {
      const createRes = await fetch('/api/playlists', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name })
      });
      if (!createRes.ok) { toastError('Could not create playlist.'); return; }
      const pl = await createRes.json();
      addingPl = false; // addAlbumToPlaylist re-guards
      await addAlbumToPlaylist(pl.id, name);
    } catch {
      toastError('Could not create playlist.');
    } finally {
      addingPl = false;
    }
  }

  function handleMenuKeydown(e: KeyboardEvent) { if (e.key === 'Escape') closeMenu(); }
  function handleOutsideClick(e: MouseEvent) {
    if (menuOpen && menuAnchor && !menuAnchor.contains(e.target as Node)) closeMenu();
  }

  async function shareAlbum() {
    closeMenu();
    if (sharing) return;
    if (!confirm(`Share all ${songs.length} song${songs.length === 1 ? '' : 's'} from "${data.album.name}" to the shared pool?`)) return;
    sharing = true;
    try {
      const res = await fetch('/api/pool/share-collection', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'album', id: data.album.id })
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        let msg = `Shared ${body.shared}`;
        if (body.duplicates) msg += `, ${body.duplicates} already there`;
        if (body.failed) msg += `, ${body.failed} failed${body.firstError ? ` (${body.firstError})` : ''}`;
        if (body.quotaBlocked) msg += `, ${body.quotaBlocked} blocked (quota)`;
        toast(msg + '.');
      } else {
        toastError(body.message ?? 'Could not share album.');
      }
    } catch {
      toastError('Could not share album.');
    } finally {
      sharing = false;
    }
  }
</script>

<svelte:window onkeydown={handleMenuKeydown} onclick={handleOutsideClick} />

<div class="album-header glass">
  <div class="album-titlebar">
    <h1 class="album-name">{data.album.name}</h1>

    <!-- Header three-dot menu -->
    <div class="menu-wrap" bind:this={menuAnchor}>
    <button
      class="btn btn-icon"
      onclick={() => (menuOpen = !menuOpen)}
      aria-label="Album options"
      aria-haspopup="true"
      aria-expanded={menuOpen}
      disabled={sharing}
    >
      <Icon name="more" size={20} />
    </button>
    {#if menuOpen}
      <div class="popover glass-solid" role="menu">
        {#if !plSubmenu}
          <button class="menu-item" role="menuitem" onclick={openPlaylistPicker} disabled={songs.length === 0}>
            <Icon name="plus" size={14} /> Add album to playlist
          </button>
          <button class="menu-item" role="menuitem" onclick={shareAlbum} disabled={songs.length === 0}>
            <Icon name="share" size={14} /> Share album to pool
          </button>
          {#if feedbackEnabled}
            <button class="menu-item" role="menuitem" onclick={() => { reportOpen = true; closeMenu(); }}>
              <Icon name="flag" size={14} /> Report a problem
            </button>
          {/if}
        {:else}
          <button class="menu-item menu-back" role="menuitem" onclick={() => (plSubmenu = false)}>
            <span style="transform:rotate(90deg);display:inline-flex"><Icon name="chevron-down" size={12} /></span> Back
          </button>
          {#if plError}
            <span class="menu-item dim">Failed to load playlists</span>
          {:else}
            {#each playlists as pl (pl.id)}
              <button class="menu-item" role="menuitem" disabled={addingPl} onclick={() => addAlbumToPlaylist(pl.id, pl.name)}>
                {pl.name}
              </button>
            {:else}
              <span class="menu-item dim">No playlists yet</span>
            {/each}
          {/if}
          <div class="menu-create">
            <input class="input" placeholder="New playlist name" maxlength="80" bind:value={newPlName}
              onkeydown={(e) => { if (e.key === 'Enter') createAndAddAlbum(); }} />
            <button class="btn btn-primary" disabled={!newPlName.trim() || addingPl} onclick={createAndAddAlbum}>
              Create &amp; add
            </button>
          </div>
        {/if}
      </div>
    {/if}
    </div>
  </div>

  <div class="album-body">
    <img class="album-cover" src={`/api/coverart/${data.album.coverArt ?? data.album.id}?size=300`} alt="" />
    <div class="album-info">
      <p class="album-artist truncate">{data.album.artist}</p>
      <p class="dim album-sub">
        {#if data.album.year}{data.album.year} · {/if}{songs.length} song{songs.length === 1 ? '' : 's'}{#if data.album.genre} · {data.album.genre}{/if}
      </p>
    </div>
  </div>

  <div class="album-actions">
    <button class="btn btn-primary" onclick={() => player.playQueue(tracks, 0, `album:${data.album.id}`)}>
      <Icon name="play" size={16} /> Play album
    </button>
    <button class="btn" onclick={() => player.playQueueShuffled(tracks)}>
      <Icon name="shuffle" size={16} /> Shuffle
    </button>
  </div>
</div>

<ol style="list-style:none;padding:0">
  {#each songs as s, i (s.id)}
    {@const isCurrent = $player.current?.id === s.id}
    <li
      style="display:flex;gap:.75rem;padding:.5rem;border-bottom:1px solid var(--border);align-items:center;touch-action:pan-y"
      oncontextmenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
      use:swipe={{
        enabled: swipeEnabled,
        onSwipeLeft: swipeHandler(swipeLeftAction, swipeHandlers(s)),
        onSwipeRight: swipeHandler(swipeRightAction, swipeHandlers(s))
      }}
    >
      {#if isCurrent}
        <NowPlayingMark id={s.id} />
      {:else}
        <button class="btn btn-icon" onclick={() => player.playQueue(tracks, i, `album:${data.album.id}`)} aria-label={`Play ${s.title}`}>
          <Icon name="play" size={16} />
        </button>
      {/if}
      <span style="flex:1;color:{isCurrent ? 'var(--accent)' : 'inherit'}">{s.title}</span>
      <FavoriteButton id={s.id} size={16} />
      <button
        class="btn btn-icon"
        onclick={() => { player.append(toTrack(s)); toast('Added to queue'); }}
        aria-label="Add to queue"
      >
        <Icon name="plus" size={16} />
      </button>
      <SongActions song={s} />
    </li>
  {/each}
</ol>

{#if reportOpen}
  <ReportProblemModal
    itemType="album"
    itemId={data.album.id}
    itemName={data.album.name}
    onClose={() => (reportOpen = false)}
  />
{/if}

<style>
  /* Album header: title row (title + menu) → cover + info → actions. */
  .album-header { padding: 1rem; margin-bottom: 1rem; }
  .album-titlebar {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.5rem;
  }
  .album-name { margin: 0; font-size: 1.5rem; line-height: 1.2; min-width: 0; overflow-wrap: anywhere; }
  .album-body {
    display: flex;
    align-items: center;
    gap: 1rem;
    margin-top: 0.85rem;
  }
  .album-cover {
    width: 140px;
    aspect-ratio: 1;
    border-radius: 10px;
    background: var(--surface);
    object-fit: cover;
    flex-shrink: 0;
  }
  .album-info { min-width: 0; display: flex; flex-direction: column; gap: 0.3rem; }
  .album-artist { margin: 0; font-size: 1.05rem; color: var(--text); }
  .album-sub { margin: 0; font-size: 0.9rem; }
  .album-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; margin-top: 1rem; }

  .menu-wrap { position: relative; flex-shrink: 0; }
  .popover {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    min-width: 180px;
    padding: 0.4rem;
    z-index: 20;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    border-radius: 8px;
    box-shadow: 0 4px 24px rgba(0,0,0,0.35);
  }
  .menu-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
    padding: 0.55rem 0.9rem;
    background: none;
    border: none;
    border-radius: 8px;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
  }
  .menu-item:hover { background: var(--surface-strong); }
  .menu-item:disabled { opacity: 0.5; cursor: default; }
  .menu-back { opacity: 0.75; font-size: 0.85rem; border-bottom: 1px solid var(--border); border-radius: 0; }
  .menu-create { display: flex; flex-direction: column; gap: 0.4rem; padding: 0.5rem 0.6rem; border-top: 1px solid var(--border); margin-top: 0.15rem; }
  .menu-create .input { font-size: 0.88rem; padding: 0.3rem 0.5rem; }
  .menu-create .btn { font-size: 0.85rem; align-self: flex-end; }
</style>
