<script lang="ts">
  import { page } from '$app/state';
  import { enhance } from '$app/forms';
  let { data, form } = $props();
  const token = $derived(page.url.searchParams.get('token') ?? '');
</script>

<main class="glass wrap">
  <h1>Create your account</h1>
  {#if !data.inviteOk}
    <p class="dim">This invite link is invalid, expired, or already used. Ask whoever runs this server for a fresh one.</p>
  {:else}
    <p class="dim">You're invited. Pick a username and password — your personal music library is created automatically.</p>
    <form method="POST" use:enhance>
      <input type="hidden" name="token" value={token} />
      <label>Username
        <input class="input" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required minlength="3" maxlength="30"
          pattern={"[a-z0-9][a-z0-9_-]{2,}"} title="lowercase letters, digits, - or _; at least 3 characters" />
      </label>
      <label>Password
        <input class="input" name="password" type="password" autocomplete="new-password" required minlength="10" />
      </label>
      {#if form?.message}<p style="color:var(--danger)">{form.message}</p>{/if}
      <button class="btn btn-primary">Create account</button>
    </form>
  {/if}
</main>

<style>
  .wrap { max-width: 22rem; margin: 16vh auto; padding: 1.5rem 1.5rem 1.75rem; }
  label { display: block; margin-bottom: 0.75rem; }
  label .input { margin-top: 0.25rem; }
</style>
