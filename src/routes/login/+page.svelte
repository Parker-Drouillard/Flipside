<script lang="ts">
  import { enhance } from '$app/forms';
  // form may come from either the login or totp action
  interface LoginForm {
    message?: string;
    totpPending?: boolean;
    preauth?: string;
    remember?: boolean;
  }
  let { form }: { form: LoginForm | null } = $props();
</script>

<main class="glass" style="max-width:20rem;margin:20vh auto;padding:1.5rem 1.5rem 1.75rem">
  {#if form?.totpPending}
    <h1>Two-factor authentication</h1>
    <p style="color:var(--text-dim);font-size:0.9rem;margin-bottom:1rem">
      Enter the 6-digit code from your authenticator app.
    </p>
    <form method="POST" action="?/totp" use:enhance>
      <input type="hidden" name="preauth" value={form.preauth ?? ''} />
      {#if form.remember}<input type="hidden" name="remember" value="on" />{/if}
      <label style="display:block;margin-bottom:1rem">
        Authentication code
        <input
          name="code"
          type="text"
          inputmode="numeric"
          autocomplete="one-time-code"
          pattern="[0-9][0-9][0-9] ?[0-9][0-9][0-9]"
          maxlength="7"
          required
          class="input"
          style="display:block;margin-top:.25rem;letter-spacing:.2em"
        />
      </label>
      {#if form?.message}<p style="color:var(--danger)">{form.message}</p>{/if}
      <button class="btn btn-primary">Verify</button>
    </form>
  {:else}
    <h1>Sign in</h1>
    <form method="POST" action="?/login" use:enhance>
      <label style="display:block;margin-bottom:.5rem">
        Username
        <input name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required class="input" style="display:block;margin-top:.25rem" />
      </label>
      <label style="display:block;margin-bottom:1rem">
        Password
        <input name="password" type="password" autocomplete="current-password" required class="input" style="display:block;margin-top:.25rem" />
      </label>
      <label style="display:flex;align-items:center;gap:.5rem;margin-bottom:1rem;font-size:0.9rem;color:var(--text-dim)">
        <input name="remember" type="checkbox" checked />
        Remember me on this device
      </label>
      {#if form?.message}<p style="color:var(--danger)">{form.message}</p>{/if}
      <button class="btn btn-primary">Sign in</button>
    </form>
  {/if}
</main>
