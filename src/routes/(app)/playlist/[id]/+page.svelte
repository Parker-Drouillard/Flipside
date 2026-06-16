<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import { player, toTrack } from '$lib/player/store';
  import Icon from '$lib/components/Icon.svelte';
  import NowPlayingMark from '$lib/components/NowPlayingMark.svelte';
  import { toast, toastError } from '$lib/components/toast';
  import type { SubsonicSong } from '$lib/server/subsonic';
  let { data } = $props();

  const pl = $derived(data.playlist);
  const songs = $derived(pl.song ?? []);

  let renaming = $state(false);
  let renameBusy = $state(false);
  let renameValue = $state('');
  let removingIndex = $state<number | null>(null);

  // ── Header three-dot menu ─────────────────────────────────────────────────
  let menuOpen = $state(false);
  let menuAnchor = $state<HTMLElement | null>(null);
  let sharing = $state(false);

  function closeMenu() { menuOpen = false; }
  function handleMenuKeydown(e: KeyboardEvent) { if (e.key === 'Escape') closeMenu(); }
  function handleOutsideClick(e: MouseEvent) {
    if (menuOpen && menuAnchor && !menuAnchor.contains(e.target as Node)) closeMenu();
  }

  async function sharePlaylist() {
    closeMenu();
    if (sharing) return;
    if (!confirm(`Share all ${songs.length} song${songs.length === 1 ? '' : 's'} from "${pl.name}" to the shared pool?`)) return;
    sharing = true;
    try {
      const res = await fetch('/api/pool/share-collection', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'playlist', id: pl.id })
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        let msg = `Shared ${body.shared}`;
        if (body.duplicates) msg += `, ${body.duplicates} already there`;
        if (body.failed) msg += `, ${body.failed} failed${body.firstError ? ` (${body.firstError})` : ''}`;
        if (body.quotaBlocked) msg += `, ${body.quotaBlocked} blocked (quota)`;
        toast(msg + '.');
      } else {
        toastError(body.message ?? 'Could not share playlist.');
      }
    } catch {
      toastError('Could not share playlist.');
    } finally {
      sharing = false;
    }
  }

  // Suggested songs
  let suggestions = $state<SubsonicSong[]>([]);
  let suggestionsLoading = $state(false);
  let addingId = $state<string | null>(null);

  $effect(() => {
    // Fetch suggestions whenever the playlist changes
    void loadSuggestions(pl.id);
  });

  async function loadSuggestions(playlistId: string) {
    suggestionsLoading = true;
    try {
      const res = await fetch(`/api/playlists/${playlistId}/suggestions`);
      if (res.ok) {
        suggestions = await res.json();
      } else {
        suggestions = [];
      }
    } catch {
      suggestions = [];
    } finally {
      suggestionsLoading = false;
    }
  }

  async function addSuggestion(song: SubsonicSong) {
    if (addingId) return;
    addingId = song.id;
    try {
      const res = await fetch(`/api/playlists/${pl.id}/tracks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trackId: song.id })
      });
      if (res.ok) {
        toast(`Added "${song.title}" to playlist.`);
        suggestions = suggestions.filter((s) => s.id !== song.id);
        await invalidateAll();
      } else {
        const body = await res.json().catch(() => ({}));
        toastError(body.message ?? 'Could not add to playlist.');
      }
    } catch {
      toastError('Could not add to playlist.');
    } finally {
      addingId = null;
    }
  }

  function startRename() {
    renameValue = pl.name;
    renaming = true;
  }

  function cancelRename() {
    renaming = false;
  }

  async function submitRename(e: SubmitEvent) {
    e.preventDefault();
    const name = renameValue.trim().slice(0, 80);
    if (!name || renameBusy) return;
    renameBusy = true;
    await fetch(`/api/playlists/${pl.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name })
    });
    renameBusy = false;
    renaming = false;
    await invalidateAll();
  }

  async function deletePlaylist() {
    if (!confirm(`Delete playlist "${pl.name}"?`)) return;
    await fetch(`/api/playlists/${pl.id}`, { method: 'DELETE' });
    location.href = '/playlists';
  }

  function playAll() {
    if (songs.length) player.playQueue(songs.map(toTrack), 0, `playlist:${pl.id}`);
  }

  function playFrom(index: number) {
    if (songs.length) player.playQueue(songs.map(toTrack), index, `playlist:${pl.id}`);
  }

  async function removeTrack(index: number) {
    removingIndex = index;
    try {
      const res = await fetch(`/api/playlists/${pl.id}/tracks`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ index })
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toastError(body.message ?? 'Could not remove track.');
      } else {
        await invalidateAll();
      }
    } catch {
      toastError('Could not remove track.');
    } finally {
      removingIndex = null;
    }
  }

  function fmtDuration(sec: number): string {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }
</script>

<svelte:window onkeydown={handleMenuKeydown} onclick={handleOutsideClick} />

<a href="/playlists" class="back dim">Playlists</a>

<div class="header">
  {#if renaming}
    <form class="rename-form" onsubmit={submitRename}>
      <input class="input rename-input" bind:value={renameValue} maxlength="80" />
      <button class="btn btn-primary" disabled={renameBusy}>Save</button>
      <button type="button" class="btn" onclick={cancelRename}>Cancel</button>
    </form>
  {:else}
    <h1 class="title">{pl.name}</h1>
    <button class="btn" onclick={startRename}>Rename</button>
  {/if}
  <span class="count dim">{songs.length} songs</span>
  {#if songs.length > 0}
    <button class="btn btn-primary" onclick={playAll}><Icon name="play" size={16} /> Play all</button>
    <button class="btn" onclick={() => player.playQueueShuffled(songs.map(toTrack))}>
      <Icon name="shuffle" size={16} /> Shuffle
    </button>
  {/if}
  <button class="btn btn-danger" onclick={deletePlaylist}><Icon name="trash" size={16} /> Delete</button>

  <!-- Three-dot menu -->
  <div class="menu-wrap" bind:this={menuAnchor}>
    <button
      class="btn btn-icon"
      onclick={() => (menuOpen = !menuOpen)}
      aria-label="Playlist options"
      aria-haspopup="true"
      aria-expanded={menuOpen}
      disabled={sharing}
    >
      <Icon name="more" size={20} />
    </button>
    {#if menuOpen}
      <div class="popover glass-solid" role="menu">
        <button class="menu-item" role="menuitem" onclick={sharePlaylist} disabled={songs.length === 0}>
          <Icon name="share" size={14} /> Share playlist to pool
        </button>
      </div>
    {/if}
  </div>
</div>

{#if songs.length === 0}
  <p class="dim empty">This playlist is empty. Add songs from an album or search page.</p>
{:else}
  <div class="tracks">
    {#each songs as song, i (song.id + '-' + i)}
      {@const isCurrent = $player.current?.id === song.id}
      <div class="glass track-row">
        <span class="track-num dim">{i + 1}</span>
        {#if isCurrent}
          <NowPlayingMark id={song.id} />
        {:else}
          <button
            class="btn btn-icon btn-primary"
            onclick={() => playFrom(i)}
            aria-label={`Play ${song.title}`}
          >
            <Icon name="play" size={14} />
          </button>
        {/if}
        <div class="track-info">
          <div class="track-title truncate" style={isCurrent ? 'color:var(--accent)' : ''}>{song.title}</div>
          <div class="track-artist dim truncate">{song.artist ?? ''}</div>
        </div>
        <span class="track-duration dim">{fmtDuration(song.duration ?? 0)}</span>
        <button
          class="btn btn-icon btn-danger"
          onclick={() => removeTrack(i)}
          disabled={removingIndex === i}
          aria-label={`Remove ${song.title} from playlist`}
        >
          <Icon name="trash" size={14} />
        </button>
      </div>
    {/each}
  </div>
{/if}

{#if suggestions.length > 0}
  <section class="suggested-section">
    <h2 class="suggested-heading">Suggested <span class="dim suggested-sub">— from the shared pool</span></h2>
    <div class="tracks">
      {#each suggestions as s (s.id)}
        <div class="glass track-row">
          <button
            class="btn btn-icon btn-primary"
            onclick={() => player.playQueue([toTrack(s)], 0)}
            aria-label={`Play ${s.title}`}
          >
            <Icon name="play" size={14} />
          </button>
          <div class="track-info">
            <div class="track-title truncate">{s.title}</div>
            <div class="track-artist dim truncate">{s.artist ?? ''}</div>
          </div>
          <span class="track-duration dim">{fmtDuration(s.duration ?? 0)}</span>
          <button
            class="btn btn-icon btn-primary"
            onclick={() => addSuggestion(s)}
            disabled={addingId === s.id}
            aria-label={`Add ${s.title} to playlist`}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
      {/each}
    </div>
  </section>
{/if}

<style>
  .back {
    display: inline-block;
    font-size: 0.88rem;
    margin-bottom: 0.25rem;
  }
  .back:hover { color: var(--accent); }

  .header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
    margin-bottom: 1.25rem;
  }
  .title { margin: 0; flex: 1 1 auto; }
  .count { font-size: 0.88rem; white-space: nowrap; }

  .menu-wrap { position: relative; flex-shrink: 0; }
  .popover {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    min-width: 200px;
    padding: 0.4rem;
    z-index: 20;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    border-radius: 8px;
    box-shadow: 0 4px 24px rgba(0, 0, 0, 0.35);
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

  .rename-form {
    display: flex;
    flex: 1 1 auto;
    gap: 0.5rem;
    align-items: center;
  }
  .rename-input { flex: 1; }

  .tracks {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    max-width: 52rem;
  }
  .track-row {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    padding: 0.5rem 0.75rem;
  }
  .track-num {
    width: 1.5rem;
    text-align: right;
    font-size: 0.82rem;
    flex-shrink: 0;
  }
  .track-info { flex: 1; min-width: 0; }
  .track-title { font-size: 0.92rem; font-weight: 540; }
  .track-artist { font-size: 0.8rem; }
  .track-duration { font-size: 0.82rem; white-space: nowrap; flex-shrink: 0; }
  .empty { margin-top: 0.75rem; }

  .suggested-section {
    margin-top: 2rem;
    max-width: 52rem;
  }

  .suggested-heading {
    font-size: 1rem;
    font-weight: 600;
    margin-bottom: 0.75rem;
  }

  .suggested-sub {
    font-weight: 400;
    font-size: 0.88rem;
  }
</style>
