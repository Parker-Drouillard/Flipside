<script lang="ts">
  import { enhance } from '$app/forms';
  let { form } = $props();
</script>

<main class="glass wrap">
  <h1>First-run setup</h1>
  <p class="dim">Creates the administrator account for this server, paired with the Navidrome admin from your .env.</p>
  <form method="POST" use:enhance>
    <label>Username
      <input class="input" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required minlength="3" maxlength="30"
        pattern={"[a-z0-9][a-z0-9_-]{2,}"} title="lowercase letters, digits, - or _; at least 3 characters" />
    </label>
    <label>Password
      <input class="input" name="password" type="password" autocomplete="new-password" required minlength="10" />
    </label>
    <label>Confirm password
      <input class="input" name="confirm" type="password" autocomplete="new-password" required minlength="10" />
    </label>
    {#if form?.message}<p style="color:var(--danger)">{form.message}</p>{/if}
    <button class="btn btn-primary">Create admin account</button>
  </form>
</main>

<style>
  .wrap { max-width: 22rem; margin: 16vh auto; padding: 1.5rem 1.5rem 1.75rem; }
  label { display: block; margin-bottom: 0.75rem; }
  label .input { margin-top: 0.25rem; }
</style>
