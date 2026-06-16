<script lang="ts">
  let { data } = $props();
</script>

<div class="glass page">
  <header class="head">
    <h1>Release notes</h1>
    <span class="ver">v{data.version}</span>
  </header>
  <!-- Repo-authored CHANGELOG, rendered to safe HTML by $lib/markdown. -->
  <div class="notes">{@html data.html}</div>
</div>

<style>
  .page { max-width: 44rem; margin: 1.5rem auto; padding: 1.5rem 1.75rem; }
  .head { display: flex; align-items: baseline; justify-content: space-between; gap: 1rem; margin-bottom: 0.5rem; }
  .head h1 { margin: 0; }
  .ver {
    font-size: 0.8rem; font-weight: 600; color: var(--accent);
    padding: 0.15rem 0.5rem; border: 1px solid var(--accent); border-radius: 999px;
  }
  .notes :global(h1) { display: none; } /* the page already has a title */
  .notes :global(h2) { font-size: 1.15rem; margin: 1.5rem 0 0.5rem; border-bottom: 1px solid var(--border); padding-bottom: 0.3rem; }
  .notes :global(h3) { font-size: 0.95rem; margin: 1rem 0 0.4rem; color: var(--text-dim); text-transform: uppercase; letter-spacing: 0.03em; }
  .notes :global(ul) { margin: 0.4rem 0; padding-left: 1.2rem; }
  .notes :global(li) { margin: 0.3rem 0; line-height: 1.45; }
  .notes :global(p) { line-height: 1.5; color: var(--text-dim); }
  .notes :global(a) { color: var(--accent); }
  .notes :global(strong) { color: var(--text); }
</style>
