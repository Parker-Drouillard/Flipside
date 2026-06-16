<script lang="ts">
  import { page } from '$app/state';
</script>

<div class="glass wrap">
  <h2>Something's offline</h2>
  <p class="dim">
    {page.status === 404
      ? 'That page does not exist.'
      : 'The music library engine is unreachable. Playback and browsing will return once it is back.'}
  </p>
  <a class="btn" href="/">Back to home</a>
</div>

<style>
  .wrap { max-width: 26rem; margin: 18vh auto; padding: 2rem; text-align: center; }
</style>
