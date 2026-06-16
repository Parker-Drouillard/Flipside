<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import Icon from '$lib/components/Icon.svelte';
  import { reportCategoryLabel } from '$lib/reports';

  let { data } = $props();

  // ---- Dashboard / stats ----
  const stats = $derived(data.stats);

  const headlineCards = $derived([
    { label: 'Active listeners', value: stats.activeListenersNow, hint: 'played in last 5 min' },
    { label: 'Sessions active', value: stats.sessionsActive, hint: 'not yet expired' },
    { label: 'Devices online', value: stats.devicesOnline, hint: 'seen in last 15 min' },
    { label: 'Logins today', value: stats.loginsToday, hint: 'sessions created today' },
    { label: 'Devices streaming', value: stats.devicesStreaming, hint: 'approx — see note' },
    { label: 'Plays (24h)', value: stats.plays24h, hint: 'tracks played' },
    { label: 'Active users (24h)', value: stats.activeUsers24h, hint: 'distinct listeners' }
  ]);

  const maxPlaysByDay = $derived(Math.max(1, ...stats.playsByDay.map((d) => d.count)));
  const maxSource = $derived(Math.max(1, ...stats.sourceBreakdown7d.map((s) => s.count)));
  const maxTopUser = $derived(Math.max(1, ...stats.topUsers7d.map((u) => u.plays)));

  function gb(bytes: number): string {
    return (bytes / 1e9).toFixed(2);
  }

  // ---- Invites ----
  let mintBusy = $state(false);
  let newInviteLink = $state('');

  async function mintInvite() {
    mintBusy = true;
    newInviteLink = '';
    const res = await fetch('/api/admin/invites', { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      newInviteLink = body.link ?? '';
      await invalidateAll();
    }
    mintBusy = false;
  }

  async function revokeInvite(id: number) {
    if (!confirm('Revoke this invite? It will no longer be usable.')) return;
    await fetch(`/api/admin/invites/${id}`, { method: 'DELETE' });
    await invalidateAll();
  }

  let copied = $state(false);
  let inviteInput: HTMLInputElement | undefined = $state();

  async function copyLink() {
    if (!newInviteLink) return;
    // navigator.clipboard only exists in secure contexts (https/localhost);
    // fall back to select + execCommand for plain-http deployments.
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(newInviteLink);
      } else if (inviteInput) {
        inviteInput.select();
        document.execCommand('copy');
      }
      copied = true;
      setTimeout(() => (copied = false), 2000);
    } catch {
      inviteInput?.select(); // worst case: leave it selected for manual Ctrl-C
    }
  }

  // ---- Users ----
  let quotaEdits: Record<number, string> = $state({});
  let userMsg: Record<number, string> = $state({});

  function quotaGb(bytes: number): string {
    return (bytes / 1e9).toFixed(1);
  }

  function usedPct(used: number, quota: number): number {
    if (quota <= 0) return 0;
    return Math.min(100, Math.round((used / quota) * 100));
  }

  async function saveQuota(userId: number) {
    const gbStr = quotaEdits[userId];
    if (gbStr === undefined || gbStr === '') return;
    const gb = parseFloat(gbStr);
    if (isNaN(gb) || gb < 0) { userMsg[userId] = 'Enter a valid number'; return; }
    const res = await fetch(`/api/admin/users/${userId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ quota_bytes: Math.round(gb * 1e9) })
    });
    if (res.ok) {
      userMsg[userId] = 'Saved.';
      quotaEdits[userId] = '';
      await invalidateAll();
    } else {
      const b = await res.json().catch(() => ({}));
      userMsg[userId] = b.message ?? 'Error saving quota.';
    }
    setTimeout(() => { userMsg[userId] = ''; }, 3000);
  }

  async function toggleDisabled(userId: number, currentlyDisabled: boolean) {
    const action = currentlyDisabled ? 'enable' : 'disable';
    if (!confirm(`${action.charAt(0).toUpperCase() + action.slice(1)} this user?`)) return;
    const res = await fetch(`/api/admin/users/${userId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ disabled: !currentlyDisabled })
    });
    if (res.ok) {
      await invalidateAll();
    } else {
      const b = await res.json().catch(() => ({}));
      userMsg[userId] = b.message ?? 'Error.';
      setTimeout(() => { userMsg[userId] = ''; }, 3000);
    }
  }

  async function reset2fa(userId: number, username: string) {
    if (!confirm(`Reset 2FA for ${username}? This will clear their TOTP enrollment and sign them out of all sessions. They will need to re-enroll.`)) return;
    const res = await fetch(`/api/admin/users/${userId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reset_2fa: true })
    });
    if (res.ok) {
      userMsg[userId] = '2FA reset — user signed out.';
      await invalidateAll();
    } else {
      const b = await res.json().catch(() => ({}));
      userMsg[userId] = b.message ?? 'Error resetting 2FA.';
    }
    setTimeout(() => { userMsg[userId] = ''; }, 4000);
  }

  // ---- Provenance ----
  let provQuery = $state('');
  let provResults: any[] = $state([]);
  let provLoading = $state(false);

  async function searchProvenance() {
    provLoading = true;
    const res = await fetch(`/api/admin/provenance?q=${encodeURIComponent(provQuery)}`);
    provResults = await res.json().catch(() => []);
    provLoading = false;
  }

  async function removeSharedFile(path: string) {
    if (!confirm(`Remove this file from the shared pool?\n${path}`)) return;
    const res = await fetch('/api/admin/shared-file', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path })
    });
    if (res.ok) {
      provResults = provResults.filter((r) => r.file_path !== path);
    } else {
      const b = await res.json().catch(() => ({}));
      alert(b.message ?? 'Could not remove file.');
    }
  }

  // ---- Feedback ----
  async function deleteFeedbackItem(id: number) {
    if (!confirm('Delete this feedback item?')) return;
    const res = await fetch(`/api/feedback?id=${id}`, { method: 'DELETE' });
    if (res.ok) await invalidateAll();
  }

  // ---- Re-link ----
  let relinkBusy = $state(false);
  let relinkResult: { checked: number; relinked: number; orphaned: number } | null = $state(null);

  let relinkError = $state('');

  async function relink() {
    relinkBusy = true;
    relinkResult = null;
    relinkError = '';
    const res = await fetch('/api/admin/relink', { method: 'POST' });
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      relinkError = b.message ?? `Re-link failed (${res.status})`;
    } else {
      relinkResult = await res.json().catch(() => null);
    }
    relinkBusy = false;
  }

  // ---- Fetch missing covers ----
  let coversBusy = $state(false);
  let coversMsg = $state('');

  async function fetchCovers() {
    if (coversBusy) return;
    coversBusy = true;
    coversMsg = '';
    try {
      const res = await fetch('/api/admin/fetch-covers', { method: 'POST' });
      const b = await res.json().catch(() => ({}));
      if (res.ok) {
        coversMsg = 'Cover backfill started — check the audit log for results.';
      } else if (res.status === 409) {
        coversMsg = 'A cover backfill is already running.';
      } else {
        coversMsg = b.message ?? `Could not start cover backfill (${res.status}).`;
      }
    } catch {
      coversMsg = 'Could not start cover backfill.';
    } finally {
      coversBusy = false;
      setTimeout(() => { coversMsg = ''; }, 6000);
    }
  }

</script>

<h1>Admin</h1>

<!-- ==================== Dashboard ==================== -->
<section class="glass section">
  <h2>Dashboard</h2>

  <div class="cards">
    {#each headlineCards as c (c.label)}
      <div class="card glass-inner">
        <span class="card-value">{c.value}</span>
        <span class="card-label">{c.label}</span>
        <span class="card-hint dim">{c.hint}</span>
      </div>
    {/each}
  </div>
  <p class="dim approx-note">
    “Devices streaming” is an approximation: play events are not tied to a session,
    so every active session of a recently-playing user is counted.
  </p>

  <!-- Plays per day (last 14 days) -->
  <h3>Plays per day <span class="dim">(last 14 days)</span></h3>
  <div class="spark" role="img" aria-label="Plays per day for the last 14 days">
    {#each stats.playsByDay as d (d.day)}
      <div class="spark-col" title="{d.day}: {d.count} plays">
        <div class="spark-bar" style="height:{Math.round((d.count / maxPlaysByDay) * 100)}%"></div>
        <span class="spark-x">{d.day.slice(5)}</span>
      </div>
    {/each}
  </div>

  <div class="two-col">
    <!-- Source breakdown -->
    <div>
      <h3>Sources <span class="dim">(last 7 days)</span></h3>
      {#if stats.sourceBreakdown7d.length}
        <div class="hbars">
          {#each stats.sourceBreakdown7d as s (s.source)}
            <div class="hbar-row">
              <span class="hbar-label">{s.source}</span>
              <div class="hbar-track">
                <div class="hbar-fill" style="width:{Math.round((s.count / maxSource) * 100)}%"></div>
              </div>
              <span class="hbar-value mono">{s.count}</span>
            </div>
          {/each}
        </div>
      {:else}
        <p class="dim">No plays in the last 7 days.</p>
      {/if}
    </div>

    <!-- Top users -->
    <div>
      <h3>Top listeners <span class="dim">(last 7 days)</span></h3>
      {#if stats.topUsers7d.length}
        <div class="hbars">
          {#each stats.topUsers7d as u (u.username)}
            <div class="hbar-row">
              <span class="hbar-label">{u.username}</span>
              <div class="hbar-track">
                <div class="hbar-fill" style="width:{Math.round((u.plays / maxTopUser) * 100)}%"></div>
              </div>
              <span class="hbar-value mono">{u.plays}</span>
            </div>
          {/each}
        </div>
      {:else}
        <p class="dim">No plays in the last 7 days.</p>
      {/if}
    </div>
  </div>

  <!-- Storage -->
  <h3>
    Storage
    <span class="dim">
      ({gb(stats.storage.totalUsedBytes)} / {gb(stats.storage.totalQuotaBytes)} GB,
      {stats.storage.pct}% — {stats.activeUsersCount}/{stats.totalUsers} users active)
    </span>
  </h3>
  {#if stats.storage.perUser.length}
    <table class="table">
      <thead>
        <tr>
          <th>User</th>
          <th>Used / Quota</th>
          <th>Usage</th>
        </tr>
      </thead>
      <tbody>
        {#each stats.storage.perUser as row (row.username)}
          <tr>
            <td>{row.username}</td>
            <td class="dim">{gb(row.usedBytes)} / {gb(row.quotaBytes)} GB</td>
            <td class="storage-cell">
              <div class="meter-bar">
                <div class="meter-fill" style="width:{row.pct}%"></div>
              </div>
              <span class="dim">{row.pct}%</span>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <p class="dim">No users yet.</p>
  {/if}

  <h3>
    Playback diagnostics
    <span class="dim">(client anomalies, last 7 days — "hidden" = device locked/backgrounded)</span>
  </h3>
  {#if stats.playbackDiagnostics.byEvent7d.length}
    <table class="table">
      <thead>
        <tr>
          <th>Event</th>
          <th>Count (7d)</th>
          <th>While hidden</th>
        </tr>
      </thead>
      <tbody>
        {#each stats.playbackDiagnostics.byEvent7d as e (e.event)}
          <tr>
            <td>{e.event}</td>
            <td>{e.count}</td>
            <td class:diag-flag={e.hidden > 0}>{e.hidden}</td>
          </tr>
        {/each}
      </tbody>
    </table>
    {#if stats.playbackDiagnostics.recent.length}
      <h4 class="dim">Recent events</h4>
      <table class="table">
        <thead>
          <tr>
            <th>When</th>
            <th>Event</th>
            <th>Visibility</th>
            <th>Source</th>
            <th>User</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>
          {#each stats.playbackDiagnostics.recent as d (d.createdAt + d.event + (d.username ?? ''))}
            <tr>
              <td class="dim">{d.createdAt}</td>
              <td>{d.event}</td>
              <td class:diag-flag={d.visibility === 'hidden'}>{d.visibility ?? '—'}</td>
              <td class="dim">{d.source ?? '—'}</td>
              <td class="dim">{d.username ?? '—'}</td>
              <td class="dim">{d.detail ?? '—'}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
  {:else}
    <p class="dim">No playback anomalies reported.</p>
  {/if}
</section>

<!-- ==================== Invites ==================== -->
<section class="glass section">
  <h2>Invites</h2>
  <button class="btn btn-primary" onclick={mintInvite} disabled={mintBusy}>
    <Icon name="plus" size={16} /> Mint invite
  </button>

  {#if newInviteLink}
    <div class="invite-result glass-inner">
      <p class="dim">Invite link (shown once — copy it now):</p>
      <div class="invite-link-row">
        <input class="input" readonly value={newInviteLink} bind:this={inviteInput} onclick={(e) => (e.target as HTMLInputElement).select()} />
        <button class="btn" onclick={copyLink}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
    </div>
  {/if}

  {#if data.invites.length}
    <table class="table">
      <thead>
        <tr>
          <th>Created</th>
          <th>Expires</th>
          <th>Used by</th>
          <th>Revoked</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {#each data.invites as inv (inv.id)}
          <tr class={inv.revoked_at ? 'dim' : inv.used_at ? 'dim' : ''}>
            <td class="mono">{inv.created_at.slice(0, 16)}</td>
            <td class="mono">{inv.expires_at.slice(0, 16)}</td>
            <td>{inv.used_by_username ?? '—'}</td>
            <td>{inv.revoked_at ? inv.revoked_at.slice(0, 16) : '—'}</td>
            <td>
              {#if !inv.used_at && !inv.revoked_at}
                <button class="btn btn-danger btn-sm" onclick={() => revokeInvite(inv.id)}>
                  <Icon name="trash" size={14} /> Revoke
                </button>
              {/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <p class="dim">No invites yet.</p>
  {/if}
</section>

<!-- ==================== Users ==================== -->
<section class="glass section">
  <h2>Users</h2>
  <table class="table">
    <thead>
      <tr>
        <th>Username</th>
        <th>Role</th>
        <th>Storage</th>
        <th>Quota (GB)</th>
        <th>Created</th>
        <th></th>
        <th></th>
      </tr>
    </thead>
    <tbody>
      {#each data.users as u (u.id)}
        <tr class={u.disabled_at ? 'dim' : ''}>
          <td>{u.username}{u.disabled_at ? ' (disabled)' : ''}</td>
          <td>{u.role}</td>
          <td class="quota-cell">
            <span class="dim">{(u.used_bytes / 1e9).toFixed(2)} / {(u.quota_bytes / 1e9).toFixed(1)} GB</span>
            <div class="meter-bar">
              <div class="meter-fill" style="width:{usedPct(u.used_bytes, u.quota_bytes)}%"></div>
            </div>
          </td>
          <td>
            <div class="quota-edit">
              <input
                class="input input-sm"
                type="number"
                min="0"
                step="1"
                placeholder={quotaGb(u.quota_bytes)}
                bind:value={quotaEdits[u.id]}
              />
              <button class="btn btn-sm" onclick={() => saveQuota(u.id)}>Save</button>
            </div>
            {#if userMsg[u.id]}<span class="dim">{userMsg[u.id]}</span>{/if}
          </td>
          <td class="mono">{u.created_at.slice(0, 10)}</td>
          <td>
            <button
              class="btn btn-sm {u.disabled_at ? 'btn-primary' : 'btn-danger'}"
              onclick={() => toggleDisabled(u.id, !!u.disabled_at)}
            >
              {u.disabled_at ? 'Enable' : 'Disable'}
            </button>
          </td>
          <td>
            {#if u.totp_enabled}
              <button
                class="btn btn-sm btn-danger"
                onclick={() => reset2fa(u.id, u.username)}
              >
                Reset 2FA
              </button>
            {/if}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
</section>

<!-- ==================== Provenance ==================== -->
<section class="glass section">
  <h2>Provenance</h2>
  <div class="search-row">
    <input
      class="input"
      placeholder="Search file path, artist, or title..."
      bind:value={provQuery}
      onkeydown={(e) => e.key === 'Enter' && searchProvenance()}
    />
    <button class="btn btn-primary" onclick={searchProvenance} disabled={provLoading}>
      <Icon name="search" size={16} /> Search
    </button>
  </div>

  {#if provResults.length}
    <table class="table">
      <thead>
        <tr>
          <th>File</th>
          <th>Action</th>
          <th>By</th>
          <th>When</th>
          <th>Source</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {#each provResults as row (row.id)}
          <tr>
            <td class="mono truncate" title={row.file_path}>{row.file_path.split('/').slice(-2).join('/')}</td>
            <td>{row.action}</td>
            <td>{row.acting_username}</td>
            <td class="mono">{row.created_at.slice(0, 16)}</td>
            <td class="mono truncate" title={row.source_path ?? ''}>{row.source_path?.split('/').pop() ?? '—'}</td>
            <td>
              {#if row.shared}
                <button class="btn btn-danger btn-sm" onclick={() => removeSharedFile(row.file_path)}>
                  <Icon name="trash" size={14} /> Remove
                </button>
              {/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else if !provLoading}
    <p class="dim">Enter a search term above to find provenance records.</p>
  {/if}
</section>

<!-- ==================== Feedback ==================== -->
{#if data.feedbackEnabled}
<section class="glass section">
  <h2>Feedback</h2>
  {#if data.feedbackItems.length}
    <table class="table">
      <thead>
        <tr>
          <th>When</th>
          <th>User</th>
          <th>Type</th>
          <th>Item</th>
          <th>Message</th>
          <th>Screenshot</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {#each data.feedbackItems as fb (fb.id)}
          <tr>
            <td class="mono">{fb.created_at.slice(0, 16)}</td>
            <td>{fb.username}</td>
            <td>
              {#if fb.item_type}
                <span title={reportCategoryLabel(fb.category)}>Report · {reportCategoryLabel(fb.category)}</span>
              {:else}
                <span class="dim">Feedback</span>
              {/if}
            </td>
            <td class="truncate" title={fb.item_name ?? fb.page ?? ''}>
              {#if fb.item_type}
                {fb.item_type}: {fb.item_name ?? fb.item_id ?? '—'}
              {:else}
                <span class="mono dim">{fb.page ?? '—'}</span>
              {/if}
            </td>
            <td class="truncate" title={fb.message}>{fb.message.slice(0, 80)}{fb.message.length > 80 ? '…' : ''}</td>
            <td>
              {#if fb.screenshot_path}
                <a href="/api/feedback/{fb.id}/screenshot" target="_blank" class="dim" rel="noreferrer">View</a>
              {:else}
                <span class="dim">—</span>
              {/if}
            </td>
            <td>
              <button class="btn btn-danger btn-sm" onclick={() => deleteFeedbackItem(fb.id)}>
                <Icon name="trash" size={14} /> Delete
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <p class="dim">No feedback yet.</p>
  {/if}
</section>
{/if}

<!-- ==================== Re-link ==================== -->
<section class="glass section">
  <h2>Station feedback re-link</h2>
  <p class="dim">After a library reorganization, re-links station feedback to any renamed/moved tracks.</p>
  <button class="btn btn-primary" onclick={relink} disabled={relinkBusy}>
    <Icon name="radio" size={16} /> Re-link station feedback
  </button>
  {#if relinkResult}
    <p class="relink-result dim">
      Checked {relinkResult.checked} tracks — re-linked {relinkResult.relinked}, orphaned {relinkResult.orphaned}.
    </p>
  {/if}
  {#if relinkError}
    <p class="relink-result" style="color: var(--danger, #e57373);">{relinkError}</p>
  {/if}
</section>

<!-- ==================== Fetch missing covers ==================== -->
<section class="glass section">
  <h2>Album artwork</h2>
  <p class="dim">Fetches cover art for shared albums that have none and writes <code>cover.jpg</code> into the album folder (Cover Art Archive, with Last.fm fallback when configured). Navidrome picks them up on its next scan.</p>
  <button class="btn btn-primary" onclick={fetchCovers} disabled={coversBusy}>
    <Icon name="note" size={16} /> Fetch missing covers
  </button>
  {#if coversMsg}
    <p class="relink-result dim">{coversMsg}</p>
  {/if}
</section>

<!-- ==================== Audit tail ==================== -->
<section class="glass section">
  <h2>Recent audit log</h2>
  {#if data.auditTail.length}
    <table class="table">
      <thead>
        <tr>
          <th>When</th>
          <th>Actor</th>
          <th>Action</th>
          <th>Detail</th>
        </tr>
      </thead>
      <tbody>
        {#each data.auditTail as entry}
          <tr>
            <td class="mono">{entry.created_at.slice(0, 16)}</td>
            <td>{entry.actor}</td>
            <td>{entry.action}</td>
            <td class="dim">{entry.detail ?? ''}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <p class="dim">No audit entries yet.</p>
  {/if}
</section>

<style>
  .section {
    padding: 1.25rem 1.5rem 1.5rem;
    margin-bottom: 1.25rem;
    max-width: 60rem;
  }
  h2 {
    margin: 0 0 1rem;
    font-size: 1rem;
    font-weight: 650;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: var(--text-dim);
  }
  .table {
    width: 100%;
    border-collapse: collapse;
    margin-top: 0.75rem;
    font-size: 0.875rem;
  }
  .table th {
    text-align: left;
    padding: 0.4rem 0.5rem;
    font-weight: 600;
    color: var(--text-dim);
    border-bottom: 1px solid var(--glass-border, rgba(255,255,255,0.1));
  }
  .table td {
    padding: 0.4rem 0.5rem;
    border-bottom: 1px solid var(--glass-border, rgba(255,255,255,0.05));
    vertical-align: middle;
  }
  .table tr:last-child td { border-bottom: none; }
  .mono { font-family: monospace; font-size: 0.8rem; }
  .truncate { max-width: 14rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  /* Invite */
  .invite-result {
    margin-top: 1rem;
    padding: 0.75rem 1rem;
    border-radius: 0.5rem;
    background: rgba(255,255,255,0.04);
    border: 1px solid var(--glass-border, rgba(255,255,255,0.1));
  }
  .invite-link-row { display: flex; gap: 0.5rem; margin-top: 0.4rem; }
  .invite-link-row .input { flex: 1; font-family: monospace; font-size: 0.8rem; }

  /* Storage meter */
  .quota-cell { min-width: 10rem; }
  .meter-bar {
    height: 4px;
    background: rgba(255,255,255,0.1);
    border-radius: 2px;
    margin-top: 3px;
    overflow: hidden;
  }
  .meter-fill {
    height: 100%;
    background: var(--accent, #6ca3ff);
    border-radius: 2px;
    transition: width 0.3s;
  }

  /* Quota edit */
  .quota-edit { display: flex; gap: 0.35rem; align-items: center; }
  .input-sm { width: 5rem; padding: 0.2rem 0.4rem; font-size: 0.85rem; }
  .btn-sm { padding: 0.2rem 0.6rem; font-size: 0.8rem; }

  /* Provenance search */
  .search-row { display: flex; gap: 0.6rem; margin-bottom: 0.75rem; }
  .search-row .input { flex: 1; }

  /* Re-link */
  .relink-result { margin-top: 0.75rem; }

  /* ---- Dashboard ---- */
  h3 {
    margin: 1.5rem 0 0.6rem;
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--text, inherit);
  }
  h3 .dim { font-weight: 400; }

  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr));
    gap: 0.75rem;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    padding: 0.75rem 0.9rem;
    border-radius: 0.6rem;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid var(--glass-border, rgba(255, 255, 255, 0.1));
  }
  .card-value { font-size: 1.6rem; font-weight: 700; line-height: 1; }
  .card-label { font-size: 0.8rem; font-weight: 600; margin-top: 0.25rem; }
  .card-hint { font-size: 0.7rem; }
  .approx-note { margin-top: 0.75rem; font-size: 0.78rem; }

  /* Plays-per-day sparkline */
  .spark {
    display: flex;
    align-items: flex-end;
    gap: 0.3rem;
    height: 90px;
    padding-top: 0.25rem;
  }
  .spark-col {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-end;
    height: 100%;
    min-width: 0;
  }
  .spark-bar {
    width: 70%;
    min-height: 2px;
    background: var(--accent, #6ca3ff);
    border-radius: 2px 2px 0 0;
    transition: height 0.3s;
  }
  .spark-x {
    margin-top: 0.25rem;
    font-size: 0.6rem;
    color: var(--text-dim);
    white-space: nowrap;
    transform: rotate(-45deg);
    transform-origin: top right;
  }

  /* Two-column layout for source/top-user bars */
  .two-col {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
    gap: 1.5rem;
  }

  /* Horizontal bars */
  .hbars { display: flex; flex-direction: column; gap: 0.4rem; }
  .hbar-row {
    display: grid;
    grid-template-columns: 6rem 1fr 2.5rem;
    align-items: center;
    gap: 0.5rem;
  }
  .hbar-label {
    font-size: 0.8rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hbar-track {
    height: 8px;
    background: rgba(255, 255, 255, 0.1);
    border-radius: 4px;
    overflow: hidden;
  }
  .hbar-fill {
    height: 100%;
    background: var(--accent, #6ca3ff);
    border-radius: 4px;
    transition: width 0.3s;
  }
  .hbar-value { text-align: right; font-size: 0.78rem; }

  /* Storage table cell */
  .storage-cell { display: flex; align-items: center; gap: 0.5rem; min-width: 9rem; }
  .storage-cell .meter-bar { flex: 1; }
  /* Highlight anomalies that happened while the page was hidden/locked — the
     signal we care about for "playback pauses while the device is locked". */
  .diag-flag { color: var(--accent); font-weight: 600; }
</style>
