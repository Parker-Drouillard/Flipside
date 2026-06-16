<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import { player } from '$lib/player/store';
  import { toTrack } from '$lib/player/store';
  import Icon from '$lib/components/Icon.svelte';
  let { data } = $props();

  let newName = $state('');
  let busy = $state(false);
  let playingId = $state<string | null>(null);

  async function createPlaylist(e: SubmitEvent) {
    e.preventDefault();
    if (!newName.trim() || busy) return;
    busy = true;
    await fetch('/api/playlists', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: newName.trim() })
    });
    newName = '';
    busy = false;
    await invalidateAll();
  }

  async function deletePlaylist(id: string, name: string) {
    if (!confirm(`Delete playlist "${name}"?`)) return;
    await fetch(`/api/playlists/${id}`, { method: 'DELETE' });
    await invalidateAll();
  }

  async function playPlaylist(id: string) {
    playingId = id;
    const res = await fetch(`/api/playlists/${id}`);
    if (res.ok) {
      const pl = await res.json();
      const songs = pl.song ?? [];
      if (songs.length) player.playQueue(songs.map(toTrack), 0);
    }
    playingId = null;
  }
</script>

<h1>Playlists</h1>

<form class="glass create" onsubmit={createPlaylist}>
  <input class="input" bind:value={newName} placeholder="New playlist name" maxlength="80" />
  <button class="btn btn-primary" disabled={busy}><Icon name="plus" size={16} /> Create</button>
</form>

<div class="list">
  {#each data.playlists as p (p.id)}
    <div class="glass row">
      <button
        class="btn btn-icon btn-primary"
        onclick={() => playPlaylist(p.id)}
        disabled={playingId === p.id}
        aria-label={`Play ${p.name}`}
      >
        <Icon name="play" />
      </button>
      <a href={`/playlist/${p.id}`} class="name truncate">{p.name}</a>
      <span class="count dim">{p.songCount ?? 0} songs</span>
      <button
        class="btn btn-icon btn-danger"
        onclick={() => deletePlaylist(p.id, p.name)}
        aria-label={`Delete ${p.name}`}
      >
        <Icon name="trash" size={16} />
      </button>
    </div>
  {:else}
    <p class="dim">No playlists yet — create one above.</p>
  {/each}
</div>

<style>
  .create { display: flex; gap: 0.6rem; padding: 0.75rem; margin-bottom: 1rem; max-width: 36rem; }
  .list { display: flex; flex-direction: column; gap: 0.6rem; max-width: 36rem; }
  .row { display: flex; align-items: center; gap: 0.75rem; padding: 0.6rem 0.75rem; }
  .name { flex: 1; font-weight: 550; }
  .count { font-size: 0.82rem; white-space: nowrap; }
</style>
