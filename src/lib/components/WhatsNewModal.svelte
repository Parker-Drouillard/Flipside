<script lang="ts">
  import { onMount } from 'svelte';
  import { shouldShowWhatsNew, WHATS_NEW_KEY } from '$lib/whats-new';

  const appVersion = __APP_VERSION__;
  let open = $state(false);

  onMount(() => {
    // Browser-only; decide once on load. We record the current version as soon as
    // we decide (not on dismiss) so the modal appears at most once per version,
    // even if the user navigates away or reloads without dismissing it.
    let lastSeen: string | null = null;
    try {
      lastSeen = localStorage.getItem(WHATS_NEW_KEY);
    } catch {
      return; // storage unavailable (private mode) — stay quiet
    }
    open = shouldShowWhatsNew(lastSeen, appVersion);
    try {
      localStorage.setItem(WHATS_NEW_KEY, appVersion);
    } catch {
      /* ignore */
    }
  });

  function dismiss() {
    open = false;
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) dismiss();
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if open}
  <div class="whats-new-overlay" onclick={dismiss} aria-hidden="true"></div>
  <div class="whats-new glass-solid" role="dialog" aria-modal="true" aria-labelledby="whats-new-title">
    <h2 id="whats-new-title" class="whats-new-title">Welcome to v{appVersion}</h2>
    <p class="whats-new-body dim">We've shipped some updates. Take a look at what's changed.</p>
    <div class="whats-new-actions">
      <a class="btn btn-primary" href="/releases" onclick={dismiss}>See what's new</a>
      <button class="btn" type="button" onclick={dismiss}>Dismiss</button>
    </div>
  </div>
{/if}

<style>
  .whats-new-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    z-index: 60;
  }
  .whats-new {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 61;
    width: min(92vw, 24rem);
    padding: 1.5rem;
    border-radius: var(--radius);
    text-align: center;
  }
  .whats-new-title {
    margin: 0 0 0.5rem;
    font-size: 1.25rem;
  }
  .whats-new-body {
    margin: 0 0 1.25rem;
    font-size: 0.9rem;
  }
  .whats-new-actions {
    display: flex;
    gap: 0.6rem;
    justify-content: center;
    flex-wrap: wrap;
  }
  .whats-new-actions .btn {
    text-decoration: none;
  }
</style>
