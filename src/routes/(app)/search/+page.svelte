<script lang="ts">
  import { player, toTrack } from '$lib/player/store';
  import AlbumGrid from '$lib/components/AlbumGrid.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import NowPlayingMark from '$lib/components/NowPlayingMark.svelte';
  import SongActions from '$lib/components/SongActions.svelte';
  import { toast } from '$lib/components/toast';
  import { dedupeSongs, dedupeAlbums } from '$lib/dedupe';

  let q = $state('');
  let results: { artist?: any[]; album?: any[]; song?: any[] } = $state({});
  let timer: ReturnType<typeof setTimeout>;
  let seq = 0;

  function onInput() {
    clearTimeout(timer);
    const mySeq = ++seq;
    timer = setTimeout(async () => {
      if (q.trim().length < 2) { if (mySeq === seq) results = {}; return; }
      const res = await fetch(`/api/library/search?q=${encodeURIComponent(q)}`);
      if (res.ok && mySeq === seq) results = await res.json();
    }, 250);
  }

  const dedupedSongs = $derived(dedupeSongs(results.song ?? []));
  const dedupedAlbums = $derived(dedupeAlbums(results.album ?? []));

  // SvelteKit snapshot: restore the query + results + scroll on back/forward so
  // tapping into a result and coming back doesn't lose the search.
  export const snapshot = {
    capture: () => ({ q, results, scrollY: typeof window !== 'undefined' ? window.scrollY : 0 }),
    restore: (v: { q: string; results: typeof results; scrollY: number }) => {
      q = v.q ?? '';
      results = v.results ?? {};
      if (typeof window !== 'undefined' && typeof v.scrollY === 'number') {
        requestAnimationFrame(() => window.scrollTo(0, v.scrollY));
      }
    }
  };
</script>

<h1>Search</h1>
<input bind:value={q} oninput={onInput} placeholder="Songs, albums, artists…"
  class="input" style="font-size:1rem;margin-bottom:1rem" autofocus />

{#if dedupedSongs.length}
  <h2>Songs</h2>
  <ul style="list-style:none;padding:0">
    {#each dedupedSongs as s (s.id)}
      {@const isCurrent = $player.current?.id === s.id}
      <li style="display:flex;gap:.75rem;padding:.4rem;align-items:center;border-bottom:1px solid var(--border)">
        {#if isCurrent}
          <NowPlayingMark id={s.id} />
        {:else}
          <button class="btn btn-icon" onclick={() => player.playQueue([toTrack(s)], 0)} aria-label={`Play ${s.title}`}>
            <Icon name="play" size={16} />
          </button>
        {/if}
        <span style="flex:1;color:{isCurrent ? 'var(--accent)' : 'inherit'}">{s.title} <span class="dim">— {s.artist}</span></span>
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
  </ul>
{/if}

{#if dedupedAlbums.length}
  <h2>Albums</h2>
  <AlbumGrid albums={dedupedAlbums} />
{/if}

{#if results.artist?.length}
  <h2>Artists</h2>
  <ul style="list-style:none;padding:0">
    {#each results.artist as a (a.id)}
      <li><a href={`/artist/${a.id}`}>{a.name}</a></li>
    {/each}
  </ul>
{/if}
