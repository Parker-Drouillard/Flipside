<script lang="ts">
  import AlbumGrid from '$lib/components/AlbumGrid.svelte';
  let { data } = $props();
</script>

<h1>{data.artist.name}</h1>
<AlbumGrid albums={data.artist.album ?? []} />
