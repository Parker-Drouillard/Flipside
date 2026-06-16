<script lang="ts">
  let { data } = $props();

  let totpEnabled = $state(data.totpEnabled);
  let phase: 'idle' | 'setup' | 'enabling' | 'disabling' = $state('idle');
  let qrDataUrl = $state('');
  let manualSecret = $state('');
  let code = $state('');
  let message = $state('');
  let busy = $state(false);

  async function startSetup() {
    busy = true;
    message = '';
    try {
      const res = await fetch('/api/account/2fa', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'setup' })
      });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      qrDataUrl = data.qrDataUrl;
      manualSecret = data.secret;
      phase = 'setup';
    } catch (e: unknown) {
      message = e instanceof Error ? e.message : 'Setup failed.';
    } finally {
      busy = false;
    }
  }

  async function enable() {
    busy = true;
    message = '';
    try {
      const res = await fetch('/api/account/2fa', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'enable', code })
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        message = json.message ?? 'Invalid code.';
        return;
      }
      totpEnabled = true;
      phase = 'idle';
      code = '';
      message = 'Two-factor authentication enabled.';
    } catch (e: unknown) {
      message = e instanceof Error ? e.message : 'Enable failed.';
    } finally {
      busy = false;
    }
  }

  async function startDisable() {
    phase = 'disabling';
    code = '';
    message = '';
  }

  async function disable() {
    busy = true;
    message = '';
    try {
      const res = await fetch('/api/account/2fa', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'disable', code })
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        message = json.message ?? 'Invalid code.';
        return;
      }
      totpEnabled = false;
      phase = 'idle';
      code = '';
      message = 'Two-factor authentication disabled.';
    } catch (e: unknown) {
      message = e instanceof Error ? e.message : 'Disable failed.';
    } finally {
      busy = false;
    }
  }

  function cancelSetup() {
    phase = 'idle';
    qrDataUrl = '';
    manualSecret = '';
    code = '';
    message = '';
  }
</script>

<div class="glass page-card">
  <h1>Two-factor authentication</h1>
  <p class="dim" style="margin-bottom:1.25rem">
    Add an extra layer of security with a time-based one-time password (TOTP) authenticator app.
  </p>

  {#if message}
    <p class="status-msg" class:ok={!message.includes('failed') && !message.includes('Invalid')}>
      {message}
    </p>
  {/if}

  {#if !totpEnabled && phase === 'idle'}
    <p style="margin-bottom:1rem">Status: <strong>disabled</strong></p>
    <button class="btn btn-primary" onclick={startSetup} disabled={busy}>
      Enable two-factor authentication
    </button>

  {:else if phase === 'setup'}
    <p style="margin-bottom:0.75rem">
      Scan the QR code below with your authenticator app (Google Authenticator, Authy, etc.),
      then enter the 6-digit code to confirm.
    </p>
    <div style="margin-bottom:1rem;text-align:center">
      <img src={qrDataUrl} alt="TOTP QR code" style="width:180px;height:180px;border-radius:var(--radius)" />
    </div>
    <details style="margin-bottom:1rem">
      <summary class="dim" style="cursor:pointer;font-size:0.85rem">Can't scan? Enter manually</summary>
      <code style="display:block;margin-top:.5rem;font-size:0.85rem;word-break:break-all;padding:.5rem;background:var(--surface-strong);border-radius:var(--radius)">
        {manualSecret}
      </code>
    </details>
    <label style="display:block;margin-bottom:0.75rem">
      Verification code
      <input
        bind:value={code}
        type="text"
        inputmode="numeric"
        autocomplete="one-time-code"
        pattern="[0-9][0-9][0-9] ?[0-9][0-9][0-9]"
        maxlength="7"
        placeholder="123456"
        class="input"
        style="display:block;margin-top:.25rem;letter-spacing:.2em;width:9rem"
      />
    </label>
    <div style="display:flex;gap:.75rem;flex-wrap:wrap">
      <button class="btn btn-primary" onclick={enable} disabled={busy || code.length < 6}>
        Confirm and enable
      </button>
      <button class="btn" onclick={cancelSetup} disabled={busy}>
        Cancel
      </button>
    </div>

  {:else if totpEnabled && phase === 'idle'}
    <p style="margin-bottom:1rem">Status: <strong style="color:var(--accent)">enabled</strong></p>
    <button class="btn" onclick={startDisable} disabled={busy}>
      Disable two-factor authentication
    </button>

  {:else if phase === 'disabling'}
    <p style="margin-bottom:0.75rem">
      Enter your current authenticator code to disable two-factor authentication.
    </p>
    <label style="display:block;margin-bottom:0.75rem">
      Verification code
      <input
        bind:value={code}
        type="text"
        inputmode="numeric"
        autocomplete="one-time-code"
        pattern="[0-9][0-9][0-9] ?[0-9][0-9][0-9]"
        maxlength="7"
        placeholder="123456"
        class="input"
        style="display:block;margin-top:.25rem;letter-spacing:.2em;width:9rem"
      />
    </label>
    <div style="display:flex;gap:.75rem;flex-wrap:wrap">
      <button class="btn btn-danger" onclick={disable} disabled={busy || code.length < 6}>
        Disable
      </button>
      <button class="btn" onclick={cancelSetup} disabled={busy}>
        Cancel
      </button>
    </div>
  {/if}
</div>

<style>
  .page-card {
    max-width: 28rem;
    margin: 2rem auto;
    padding: 1.75rem;
  }

  .status-msg {
    padding: 0.6rem 0.875rem;
    border-radius: var(--radius);
    margin-bottom: 1rem;
    background: var(--danger);
    color: #fff;
    font-size: 0.9rem;
  }

  .status-msg.ok {
    background: var(--accent);
  }

  .btn-danger {
    background: var(--danger);
    color: #fff;
    border: none;
  }

  .btn-danger:hover {
    filter: brightness(1.1);
  }
</style>
