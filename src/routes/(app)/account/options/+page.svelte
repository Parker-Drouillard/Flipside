<script lang="ts">
  import { toast, toastError } from '$lib/components/toast';
  import { invalidateAll } from '$app/navigation';

  let { data } = $props();

  let suggestionsEnabled = $state(data.suggestionsEnabled);
  let crossfadeSeconds = $state(data.crossfadeSeconds);
  let streamQuality = $state(data.streamQuality);
  let swipeEnabled = $state(data.swipeEnabled);
  let swipeLeftAction = $state(data.swipeLeftAction);
  let swipeRightAction = $state(data.swipeRightAction);
  let shareLibraryAuto = $state(data.shareLibraryAuto);
  let sharingLibrary = $state(false);

  // Keep in sync if layout re-loads data
  $effect(() => { suggestionsEnabled = data.suggestionsEnabled; });
  $effect(() => { crossfadeSeconds = data.crossfadeSeconds; });
  $effect(() => { streamQuality = data.streamQuality; });
  $effect(() => { swipeEnabled = data.swipeEnabled; });
  $effect(() => { swipeLeftAction = data.swipeLeftAction; });
  $effect(() => { swipeRightAction = data.swipeRightAction; });
  $effect(() => { shareLibraryAuto = data.shareLibraryAuto; });

  async function saveSwipe(patch: Record<string, unknown>) {
    const prev = { swipeEnabled, swipeLeftAction, swipeRightAction };
    if ('swipe_enabled' in patch) swipeEnabled = patch.swipe_enabled as boolean;
    if ('swipe_left_action' in patch) swipeLeftAction = patch.swipe_left_action as string;
    if ('swipe_right_action' in patch) swipeRightAction = patch.swipe_right_action as string;
    try {
      const res = await fetch('/api/account', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch)
      });
      if (!res.ok) throw new Error(await res.text());
      toast('Swipe setting saved');
      await invalidateAll();
    } catch {
      swipeEnabled = prev.swipeEnabled; swipeLeftAction = prev.swipeLeftAction; swipeRightAction = prev.swipeRightAction;
      toastError('Failed to save setting.');
    }
  }
  // (svelte warns about initial-capture in $state; the $effects above keep these live)

  async function saveSuggestions(enabled: boolean) {
    suggestionsEnabled = enabled;
    try {
      const res = await fetch('/api/account', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ suggestions_enabled: enabled })
      });
      if (!res.ok) throw new Error(await res.text());
      toast('Playlist suggestions ' + (enabled ? 'enabled' : 'disabled'));
      await invalidateAll();
    } catch {
      toastError('Failed to save setting.');
      suggestionsEnabled = !enabled; // revert
    }
  }

  async function saveCrossfade(seconds: number) {
    const previous = crossfadeSeconds;
    crossfadeSeconds = seconds;
    try {
      const res = await fetch('/api/account', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ crossfade_seconds: seconds })
      });
      if (!res.ok) throw new Error(await res.text());
      toast('Crossfade saved');
      await invalidateAll();
    } catch {
      crossfadeSeconds = previous; // roll the select back to the saved value
      toastError('Failed to save setting.');
    }
  }

  async function saveStreamQuality(quality: string) {
    const previous = streamQuality;
    streamQuality = quality;
    try {
      const res = await fetch('/api/account', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stream_quality: quality })
      });
      if (!res.ok) throw new Error(await res.text());
      toast('Streaming quality saved');
      await invalidateAll();
    } catch {
      streamQuality = previous;
      toastError('Failed to save setting.');
    }
  }

  async function saveShareLibraryAuto(enabled: boolean) {
    const previous = shareLibraryAuto;
    shareLibraryAuto = enabled;
    try {
      const res = await fetch('/api/account', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ share_library_auto: enabled })
      });
      if (!res.ok) throw new Error(await res.text());
      toast(enabled ? 'Sharing your entire library — including future uploads' : 'Auto-share turned off');
      await invalidateAll();
    } catch {
      shareLibraryAuto = previous; // revert the toggle
      toastError('Failed to save setting.');
    }
  }

  async function shareLibrary() {
    if (sharingLibrary) return;
    if (!confirm(
      'Share your entire library to the pool?\n\n' +
      'This copies every song, counts against your storage quota, and may take ' +
      'a while to finish. The results will land in the Shared pool.'
    )) return;
    sharingLibrary = true;
    try {
      const res = await fetch('/api/pool/share-library', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        toast('Library share started');
      } else if (res.status === 409) {
        toastError('A library share is already running.');
      } else {
        toastError(body.message ?? 'Could not start library share.');
      }
    } catch {
      toastError('Could not start library share.');
    } finally {
      sharingLibrary = false;
    }
  }
</script>

<div class="glass page-card">
  <h1>Options</h1>
  <p class="dim" style="margin-bottom: 1.75rem">
    Your account settings. Changes save immediately.
  </p>

  <div class="settings-list">
    <!-- Playlist suggestions -->
    <div class="setting-row">
      <div class="setting-text">
        <span class="setting-label">Playlist suggestions</span>
        <span class="dim setting-desc">Show AI-generated playlist suggestions on the home screen.</span>
      </div>
      <button
        type="button"
        class="toggle-btn"
        class:toggle-on={suggestionsEnabled}
        onclick={() => saveSuggestions(!suggestionsEnabled)}
        aria-pressed={suggestionsEnabled}
        aria-label="Toggle playlist suggestions"
      ></button>
    </div>

    <!-- Crossfade -->
    <div class="setting-row">
      <div class="setting-text">
        <label class="setting-label" for="crossfade-select">Crossfade</label>
        <span class="dim setting-desc">
          Blend the end of one track into the next.
          <span class="crossfade-hint">(where the platform allows)</span>
        </span>
      </div>
      <select
        id="crossfade-select"
        class="crossfade-select"
        value={crossfadeSeconds}
        onchange={(e) => saveCrossfade(Number((e.target as HTMLSelectElement).value))}
      >
        <option value={0}>Off</option>
        <option value={3}>3 s</option>
        <option value={6}>6 s</option>
        <option value={9}>9 s</option>
        <option value={12}>12 s</option>
      </select>
    </div>

    <!-- Streaming quality -->
    <div class="setting-row">
      <div class="setting-text">
        <label class="setting-label" for="quality-select">Streaming quality</label>
        <span class="dim setting-desc">
          Lossless streams the original file (FLAC where available); lower tiers
          transcode on the fly to save data. You can also toggle lossless per-session
          from the player.
        </span>
      </div>
      <select
        id="quality-select"
        class="crossfade-select"
        value={streamQuality}
        onchange={(e) => saveStreamQuality((e.target as HTMLSelectElement).value)}
      >
        <option value="lossless">Lossless</option>
        <option value="high">High (320k)</option>
        <option value="saver">Data saver (128k)</option>
      </select>
    </div>

    <!-- Swipe gesture -->
    <div class="setting-row">
      <div class="setting-text">
        <span class="setting-label">Swipe gesture</span>
        <span class="dim setting-desc">Swipe a track row to run a quick action (touch devices).</span>
      </div>
      <button
        type="button"
        class="toggle-btn"
        class:toggle-on={swipeEnabled}
        onclick={() => saveSwipe({ swipe_enabled: !swipeEnabled })}
        aria-pressed={swipeEnabled}
        aria-label="Toggle swipe gesture"
      ></button>
    </div>

    {#if swipeEnabled}
      <div class="setting-row">
        <div class="setting-text">
          <label class="setting-label" for="swipe-left">Swipe left</label>
        </div>
        <select id="swipe-left" class="crossfade-select" value={swipeLeftAction}
          onchange={(e) => saveSwipe({ swipe_left_action: (e.target as HTMLSelectElement).value })}>
          <option value="none">None</option>
          <option value="add_library">Add to my library</option>
          <option value="favorite">Like (heart)</option>
          <option value="queue">Add to queue</option>
        </select>
      </div>
      <div class="setting-row">
        <div class="setting-text">
          <label class="setting-label" for="swipe-right">Swipe right</label>
        </div>
        <select id="swipe-right" class="crossfade-select" value={swipeRightAction}
          onchange={(e) => saveSwipe({ swipe_right_action: (e.target as HTMLSelectElement).value })}>
          <option value="none">None</option>
          <option value="add_library">Add to my library</option>
          <option value="favorite">Like (heart)</option>
          <option value="queue">Add to queue</option>
        </select>
      </div>
    {/if}
  </div>
</div>

<div class="glass page-card">
  <h2 class="section-heading">Sharing</h2>

  <div class="settings-list">
    <!-- Continuous auto-share toggle -->
    <div class="setting-row">
      <div class="setting-text">
        <span class="setting-label">Share your entire library</span>
        <span class="dim setting-desc">
          Keeps your whole library in the Shared pool, including everything you
          upload from now on, until you turn this off. Copies count against your
          storage quota.
        </span>
      </div>
      <button
        type="button"
        class="toggle-btn"
        class:toggle-on={shareLibraryAuto}
        onclick={() => saveShareLibraryAuto(!shareLibraryAuto)}
        aria-pressed={shareLibraryAuto}
        aria-label="Toggle sharing your entire library"
      ></button>
    </div>

    <!-- One-shot snapshot share -->
    <div class="setting-row">
      <div class="setting-text">
        <span class="setting-label">Share once</span>
        <span class="dim setting-desc">
          Take a one-time snapshot: copy every song currently in your library
          into the Shared pool. This counts against your storage quota and may
          take a while.
        </span>
      </div>
      <button
        type="button"
        class="btn"
        onclick={shareLibrary}
        disabled={sharingLibrary}
      >
        Share once
      </button>
    </div>
  </div>
</div>

<style>
  .page-card {
    max-width: 32rem;
    margin: 2rem auto;
    padding: 1.75rem;
  }

  .section-heading {
    margin: 0 0 1rem;
    font-size: 1.1rem;
  }

  .settings-list {
    display: flex;
    flex-direction: column;
    gap: 0;
  }

  .setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 1rem 0;
    border-bottom: 1px solid var(--border);
  }

  .setting-row:last-child {
    border-bottom: none;
  }

  .setting-text {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    flex: 1;
    min-width: 0;
  }

  .setting-label {
    font-size: 0.95rem;
    color: var(--text);
    font-weight: 500;
  }

  .setting-desc {
    font-size: 0.8rem;
    line-height: 1.35;
  }

  .crossfade-hint {
    display: inline;
  }

  /* Toggle switch */
  .toggle-btn {
    position: relative;
    width: 2.4rem;
    height: 1.3rem;
    border-radius: 0.65rem;
    border: none;
    background: var(--border);
    cursor: pointer;
    transition: background 0.2s;
    flex-shrink: 0;
  }

  .toggle-btn::after {
    content: '';
    position: absolute;
    top: 0.18rem;
    left: 0.18rem;
    width: 0.94rem;
    height: 0.94rem;
    border-radius: 50%;
    background: var(--text-dim);
    transition: transform 0.2s, background 0.2s;
  }

  .toggle-btn.toggle-on {
    background: var(--accent);
  }

  .toggle-btn.toggle-on::after {
    transform: translateX(1.1rem);
    background: #fff;
  }

  /* Crossfade select */
  .crossfade-select {
    background: var(--surface-strong);
    border: 1px solid var(--border);
    color: var(--text);
    border-radius: 8px;
    padding: 0.3rem 0.6rem;
    font: inherit;
    font-size: 0.9rem;
    cursor: pointer;
    flex-shrink: 0;
  }
</style>
