<script lang="ts">
  import { player, toTrack } from '$lib/player/store';
  import Icon from '$lib/components/Icon.svelte';
  import NowPlayingMark from '$lib/components/NowPlayingMark.svelte';
  import SongActions from '$lib/components/SongActions.svelte';
  import FavoriteButton from '$lib/components/FavoriteButton.svelte';

  let { data } = $props();
  const songs = $derived(data.songs ?? []);
  const tracks = $derived(songs.map(toTrack));
</script>

<div class="glass header">
  <div class="hero-icon"><Icon name="heart" size={40} /></div>
  <div style="flex:1;min-width:0">
    <h1 style="margin:0">Liked Songs</h1>
    <p class="dim" style="margin:.25rem 0">{songs.length} song{songs.length === 1 ? '' : 's'}</p>
    <div style="display:flex;gap:.5rem;flex-wrap:wrap">
      <button class="btn btn-primary" disabled={!songs.length} onclick={() => player.playQueue(tracks, 0)}>
        <Icon name="play" size={16} /> Play
      </button>
      <button class="btn" disabled={!songs.length} onclick={() => player.playQueueShuffled(tracks)}>
        <Icon name="shuffle" size={16} /> Shuffle
      </button>
    </div>
  </div>
</div>

{#if !songs.length}
  <p class="dim empty">No liked songs yet — tap the heart on any track to add it here.</p>
{:else}
  <ol class="rows">
    {#each songs as s, i (s.id)}
      {@const isCurrent = $player.current?.id === s.id}
      <li class="row">
        {#if isCurrent}
          <NowPlayingMark id={s.id} />
        {:else}
          <button class="btn btn-icon" onclick={() => player.playQueue(tracks, i)} aria-label={`Play ${s.title}`}>
            <Icon name="play" size={16} />
          </button>
        {/if}
        <span class="info">
          <span class="title truncate" style="color:{isCurrent ? 'var(--accent)' : 'inherit'}">{s.title}</span>
          <span class="dim artist truncate">{s.artist ?? ''}{s.album ? ` · ${s.album}` : ''}</span>
        </span>
        <FavoriteButton id={s.id} size={16} />
        <SongActions song={s} />
      </li>
    {/each}
  </ol>
{/if}

<style>
  .header { display: flex; gap: 1rem; align-items: flex-end; padding: 1rem; margin-bottom: 1rem; }
  .hero-icon {
    width: 96px; height: 96px; flex-shrink: 0; border-radius: 8px;
    display: flex; align-items: center; justify-content: center;
    color: #fff; background: linear-gradient(135deg, var(--accent), var(--danger));
  }
  .rows { list-style: none; padding: 0; margin: 0; }
  .row { display: flex; gap: 0.75rem; padding: 0.5rem; border-bottom: 1px solid var(--border); align-items: center; }
  .info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .title { font-size: 0.95rem; }
  .artist { font-size: 0.82rem; }
  .empty { text-align: center; margin-top: 2rem; }
</style>
