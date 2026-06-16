<script lang="ts">
  import { player } from '$lib/player/store';
  import Icon from '$lib/components/Icon.svelte';
  import ReportProblemModal from '$lib/components/ReportProblemModal.svelte';
  import { toast, toastError } from '$lib/components/toast';
  import { afterNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import { favorites, toggleFavorite } from '$lib/stores/favorites';

  interface Props {
    song: {
      id: string;
      title?: string;
      artist?: string;
      album?: string;
      genre?: string;
      year?: number;
      musicBrainzId?: string;
    };
    /** @deprecated — prefer the toast system; kept for compatibility */
    onmessage?: (msg: string) => void;
  }

  let { song, onmessage }: Props = $props();

  let rootEl: HTMLDivElement | undefined = $state();
  let open = $state(false);
  /** null = idle, 'playlists' = showing playlist sub-list, 'newPlaylist' = showing inline create */
  let submenu = $state<'playlists' | 'newPlaylist' | null>(null);
  let playlists = $state<Array<{ id: string; name: string }>>([]);
  let playlistsError = $state(false);
  let newPlaylistName = $state('');
  let busy = $state(false);

  /** Position for context-menu (right-click) mode. null = use relative positioning. */
  let contextPos = $state<{ x: number; y: number } | null>(null);

  // "Report a problem" — only offered when the feedback pipeline is enabled.
  const feedbackEnabled = $derived(Boolean((page.data as { feedbackEnabled?: boolean }).feedbackEnabled));
  let reportOpen = $state(false);

  function notify(msg: string, isError = false) {
    if (isError) {
      toastError(msg);
    } else {
      toast(msg);
    }
    onmessage?.(msg);
  }

  function close() {
    open = false;
    submenu = null;
    newPlaylistName = '';
    contextPos = null;
  }

  function toggle() {
    if (open) { close(); return; }
    open = true;
    contextPos = null;
    submenu = null;
  }

  /** Open at a specific pointer position (right-click). */
  export function openAt(x: number, y: number) {
    open = true;
    submenu = null;
    newPlaylistName = '';
    contextPos = clampPos(x, y);
  }

  function clampPos(x: number, y: number): { x: number; y: number } {
    const menuW = 200;
    const menuH = 200; // approximate
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    return {
      x: Math.min(x, vw - menuW - 8),
      y: Math.min(y, vh - menuH - 8)
    };
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') close();
  }

  function onOutsideClick(e: MouseEvent) {
    if (rootEl && !rootEl.contains(e.target as Node)) close();
  }

  afterNavigate(() => { close(); reportOpen = false; });

  async function startStation() {
    close();
    busy = true;
    try {
      const stationName = `${song.title ?? 'Song'} Radio`.slice(0, 80);
      const res = await fetch('/api/stations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: stationName,
          seed: {
            trackId: song.id,
            mbid: song.musicBrainzId ?? null,
            artist: song.artist ?? null,
            title: song.title ?? null,
            album: song.album ?? null,
            genre: song.genre ?? null,
            year: song.year ?? null
          }
        })
      });
      if (res.ok) {
        const { id, name } = await res.json();
        await player.startStation({ id, name });
        notify(`Station "${name}" started.`);
      } else {
        const body = await res.json().catch(() => ({}));
        notify(body.message ?? 'Could not create station.', true);
      }
    } catch {
      notify('Could not create station.', true);
    } finally {
      busy = false;
    }
  }

  async function openPlaylistSubmenu() {
    submenu = 'playlists';
    playlistsError = false;
    try {
      const res = await fetch('/api/playlists');
      if (res.ok) {
        const data = await res.json();
        // /api/playlists returns the array directly
        playlists = Array.isArray(data) ? data : [];
      } else {
        playlistsError = true;
        playlists = [];
      }
    } catch {
      playlistsError = true;
      playlists = [];
    }
  }

  async function addToPlaylist(playlistId: string, playlistName: string) {
    close();
    busy = true;
    try {
      const res = await fetch(`/api/playlists/${playlistId}/tracks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trackId: song.id })
      });
      if (res.ok) {
        notify(`Added to "${playlistName}".`);
      } else {
        const body = await res.json().catch(() => ({}));
        notify(body.message ?? 'Could not add to playlist.', true);
      }
    } catch {
      notify('Could not add to playlist.', true);
    } finally {
      busy = false;
    }
  }

  async function createAndAdd() {
    const name = newPlaylistName.trim().slice(0, 80);
    if (!name) return;
    close();
    busy = true;
    try {
      const createRes = await fetch('/api/playlists', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name })
      });
      if (!createRes.ok) {
        const body = await createRes.json().catch(() => ({}));
        notify(body.message ?? 'Could not create playlist.', true);
        return;
      }
      const playlist = await createRes.json();
      const addRes = await fetch(`/api/playlists/${playlist.id}/tracks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trackId: song.id })
      });
      if (addRes.ok) {
        notify(`Added to new playlist "${name}".`);
      } else {
        const body = await addRes.json().catch(() => ({}));
        notify(body.message ?? `Playlist "${name}" created but could not add song.`, true);
      }
    } catch {
      notify('Could not create playlist.', true);
    } finally {
      busy = false;
    }
  }

  async function shareToPool() {
    close();
    busy = true;
    try {
      const res = await fetch('/api/pool/share', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trackId: song.id })
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        notify(body.duplicate ? 'Already in the shared pool.' : 'Shared to the pool.');
      } else {
        notify(body.message ?? 'That did not work.', true);
      }
    } catch {
      notify('That did not work.', true);
    } finally {
      busy = false;
    }
  }

  async function addToLibrary() {
    close();
    busy = true;
    try {
      const res = await fetch('/api/pool/claim', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trackId: song.id })
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        notify('Added to your library.');
      } else {
        notify(body.message ?? 'That did not work.', true);
      }
    } catch {
      notify('That did not work.', true);
    } finally {
      busy = false;
    }
  }
</script>

<svelte:window onkeydown={onKeydown} onclick={onOutsideClick} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="song-actions-root"
  style="position:relative;display:inline-block"
  bind:this={rootEl}
  oncontextmenu={(e) => { e.preventDefault(); openAt(e.clientX, e.clientY); }}
>
  <button
    class="btn btn-icon"
    onclick={toggle}
    aria-label="More actions"
    aria-haspopup="true"
    aria-expanded={open}
    disabled={busy}
  >
    <Icon name="more" size={16} />
  </button>

  {#if open}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="menu glass-solid"
      class:menu-context={contextPos !== null}
      style={contextPos ? `position:fixed;left:${contextPos.x}px;top:${contextPos.y}px;right:auto;` : ''}
      role="menu"
      tabindex="-1"
    >
      {#if submenu === null}
        <button class="menu-item" role="menuitem" onclick={() => { toggleFavorite(song.id); close(); }}>
          <Icon name={$favorites.has(song.id) ? 'heart' : 'heart-outline'} size={14} />
          {$favorites.has(song.id) ? 'Remove from liked' : 'Add to liked'}
        </button>
        <button class="menu-item" role="menuitem" onclick={startStation}>
          <Icon name="radio" size={14} /> Start station
        </button>
        <button class="menu-item" role="menuitem" onclick={openPlaylistSubmenu}>
          <Icon name="plus" size={14} /> Add to playlist
          <span class="chevron"><Icon name="chevron-down" size={12} /></span>
        </button>
        <button class="menu-item" role="menuitem" onclick={shareToPool}>
          <Icon name="share" size={14} /> Share to pool
        </button>
        <button class="menu-item" role="menuitem" onclick={addToLibrary}>
          <Icon name="download" size={14} /> Add to my library
        </button>
        {#if feedbackEnabled}
          <button class="menu-item" role="menuitem" onclick={() => { reportOpen = true; close(); }}>
            <Icon name="flag" size={14} /> Report a problem
          </button>
        {/if}

      {:else if submenu === 'playlists'}
        <button class="menu-item menu-back" role="menuitem" onclick={() => (submenu = null)}>
          <span class="icon-back"><Icon name="chevron-down" size={12} /></span> Back
        </button>
        {#if playlistsError}
          <span class="menu-item dim menu-empty">Failed to load playlists</span>
        {:else}
          {#each playlists as pl (pl.id)}
            <button class="menu-item" role="menuitem" onclick={() => addToPlaylist(pl.id, pl.name)}>
              {pl.name}
            </button>
          {:else}
            <span class="menu-item dim menu-empty">No playlists</span>
          {/each}
        {/if}
        <button class="menu-item menu-new" role="menuitem" onclick={() => (submenu = 'newPlaylist')}>
          <Icon name="plus" size={14} /> New playlist…
        </button>

      {:else if submenu === 'newPlaylist'}
        <button class="menu-item menu-back" role="menuitem" onclick={() => (submenu = 'playlists')}>
          <span class="icon-back"><Icon name="chevron-down" size={12} /></span> Back
        </button>
        <div class="menu-create">
          <!-- svelte-ignore a11y_autofocus -->
          <input
            class="input"
            bind:value={newPlaylistName}
            placeholder="Playlist name"
            maxlength="80"
            autofocus
            onkeydown={(e) => { if (e.key === 'Enter') createAndAdd(); }}
          />
          <button class="btn btn-primary" onclick={createAndAdd} disabled={!newPlaylistName.trim()}>
            Create &amp; add
          </button>
        </div>
      {/if}
    </div>
  {/if}
</div>

{#if reportOpen}
  <ReportProblemModal
    itemType="song"
    itemId={song.id}
    itemName={song.title ?? 'Song'}
    onClose={() => (reportOpen = false)}
  />
{/if}

<style>
  .menu {
    position: absolute;
    right: 0;
    top: calc(100% + 4px);
    min-width: 180px;
    z-index: 20;
    padding: 0.25rem 0;
    border-radius: 8px;
    box-shadow: 0 4px 24px rgba(0,0,0,0.35);
  }

  .menu-context {
    /* When opened via right-click, position is applied inline as fixed */
    z-index: 100;
  }

  .menu-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
    padding: 0.45rem 0.9rem;
    background: none;
    border: none;
    color: inherit;
    font: inherit;
    font-size: 0.9rem;
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
  }

  .menu-item:hover {
    background: var(--surface);
  }

  .menu-empty {
    cursor: default;
    opacity: 0.6;
  }

  .menu-empty:hover {
    background: none;
  }

  .icon-back {
    transform: rotate(90deg);
    display: inline-flex;
    align-items: center;
  }

  .chevron {
    margin-left: auto;
    transform: rotate(-90deg);
    display: inline-flex;
    align-items: center;
  }

  .menu-back {
    opacity: 0.75;
    font-size: 0.82rem;
    border-bottom: 1px solid var(--border);
    margin-bottom: 0.15rem;
  }

  .menu-new {
    border-top: 1px solid var(--border);
    margin-top: 0.15rem;
  }

  .menu-create {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    padding: 0.5rem 0.9rem;
  }

  .menu-create .input {
    font-size: 0.88rem;
    padding: 0.3rem 0.5rem;
  }

  .menu-create .btn {
    font-size: 0.88rem;
    align-self: flex-end;
  }
</style>
