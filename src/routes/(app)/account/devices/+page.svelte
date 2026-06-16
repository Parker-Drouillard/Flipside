<script lang="ts">
  import { toast, toastError } from '$lib/components/toast';
  import { invalidateAll } from '$app/navigation';

  let { data } = $props();

  let devices = $derived(data.devices);
  let revoking = $state<number | null>(null);

  // Friendly relative-ish timestamp ("2 hours ago"); falls back to a date.
  function relative(iso: string): string {
    const ms = Date.parse(iso.replace(' ', 'T') + 'Z');
    if (!Number.isFinite(ms)) return iso;
    const diff = Date.now() - ms;
    const min = Math.round(diff / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return `${min} min ago`;
    const hr = Math.round(min / 60);
    if (hr < 24) return `${hr} hr ago`;
    const days = Math.round(hr / 24);
    if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
    return new Date(ms).toLocaleDateString();
  }

  async function revoke(id: number) {
    revoking = id;
    try {
      const res = await fetch(`/api/devices/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await res.text());
      toast('Device signed out');
      await invalidateAll();
    } catch {
      toastError('Could not sign out that device');
    } finally {
      revoking = null;
    }
  }
</script>

<svelte:head><title>Devices</title></svelte:head>

<section class="wrap">
  <h1>Devices</h1>
  <p class="dim">Sessions currently signed in to your account. Sign out any you don't recognise.</p>

  <ul class="device-list">
    {#each devices as d (d.id)}
      <li class="device glass">
        <div class="meta">
          <div class="label">
            {d.label}
            {#if d.current}<span class="badge">This device</span>{/if}
          </div>
          <div class="dim seen">Last active {relative(d.lastSeenAt)}</div>
        </div>
        {#if !d.current}
          <button class="btn" disabled={revoking === d.id} onclick={() => revoke(d.id)}>
            {revoking === d.id ? 'Signing out…' : 'Revoke'}
          </button>
        {/if}
      </li>
    {/each}
  </ul>
</section>

<style>
  .wrap { max-width: 40rem; margin: 0 auto; }
  h1 { margin-bottom: 0.25rem; }
  .dim { color: var(--text-dim); }
  .device-list { list-style: none; padding: 0; margin: 1rem 0 0; display: flex; flex-direction: column; gap: 0.6rem; }
  .device {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.85rem 1rem;
  }
  .label { font-weight: 600; display: flex; align-items: center; gap: 0.5rem; }
  .seen { font-size: 0.85rem; margin-top: 0.15rem; }
  .badge {
    font-size: 0.7rem;
    font-weight: 500;
    padding: 0.1rem 0.45rem;
    border-radius: 999px;
    background: var(--surface-strong);
    color: var(--accent);
  }
</style>
