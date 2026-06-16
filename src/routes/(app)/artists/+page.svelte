<script lang="ts">
  let { data } = $props();
</script>

<h1>Artists</h1>
<ul style="list-style:none;padding:0;columns:2">
  {#each data.artists as a (a.id)}
    <li style="padding:.3rem 0"><a href={`/artist/${a.id}`}>{a.name}</a></li>
  {/each}
</ul>
