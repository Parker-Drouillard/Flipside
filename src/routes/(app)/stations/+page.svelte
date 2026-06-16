<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import { player } from '$lib/player/store';
  import Icon from '$lib/components/Icon.svelte';
  let { data } = $props();

  let newName = $state('');
  let busy = $state(false);

  async function createStation(e: SubmitEvent) {
    e.preventDefault();
    if (!newName.trim() || busy) return;
    busy = true;
    await fetch('/api/stations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: newName.trim() })
    });
    newName = '';
    busy = false;
    await invalidateAll();
  }

  function fmt(dateStr: string) {
    try { return new Date(dateStr).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch { return dateStr; }
  }
</script>

<h1>Stations</h1>
<p class="dim">A station learns from your likes and dislikes — rate songs while it plays and it drifts toward what fits.</p>

<form class="glass create" onsubmit={createStation}>
  <input class="input" bind:value={newName} placeholder="New station name (e.g. Happy)" maxlength="80" />
  <button class="btn btn-primary" disabled={busy}><Icon name="plus" size={16} /> Create</button>
</form>

<div class="list">
  {#each data.stations as s (s.id)}
    <div class="glass row">
      <button class="btn btn-icon btn-primary" onclick={() => player.startStation({ id: s.id, name: s.name })} aria-label={`Play ${s.name}`}>
        <Icon name="play" />
      </button>
      <a class="name truncate" href="/station/{s.id}">{s.name}</a>
      <span class="dim created">created {fmt(s.created_at)}</span>
    </div>
  {:else}
    <p class="dim">No stations yet — create one above and press play.</p>
  {/each}
</div>

<style>
  .create { display: flex; gap: 0.6rem; padding: 0.75rem; margin-bottom: 1rem; max-width: 34rem; }
  .list { display: flex; flex-direction: column; gap: 0.6rem; max-width: 34rem; }
  .row { display: flex; align-items: center; gap: 0.75rem; padding: 0.6rem 0.75rem; }
  .name { flex: 1; font-weight: 550; }
  .created { font-size: 0.8rem; white-space: nowrap; }
</style>
