<script lang="ts">
  import { page } from '$app/state';

  let { data } = $props();

  let message = $state('');
  let screenshotFile: File | null = $state(null);
  let fileInputEl: HTMLInputElement | undefined = $state();
  let submitting = $state(false);
  let thanks = $state(false);
  let errorMsg = $state('');

  const MAX_MESSAGE = 4000;

  function onFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    screenshotFile = file;
  }

  function clearFile() {
    screenshotFile = null;
    if (fileInputEl) fileInputEl.value = '';
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (submitting) return;
    submitting = true;
    errorMsg = '';

    const form = new FormData();
    form.set('message', message);
    form.set('page', page.url.pathname || (typeof document !== 'undefined' ? document.referrer : ''));
    if (screenshotFile) {
      form.set('screenshot', screenshotFile);
    }

    try {
      const res = await fetch('/api/feedback', { method: 'POST', body: form });
      if (res.ok) {
        thanks = true;
      } else {
        const body = await res.json().catch(() => ({}));
        errorMsg = body.message ?? `Error ${res.status}`;
      }
    } catch {
      errorMsg = 'Network error — please try again.';
    } finally {
      submitting = false;
    }
  }
</script>

<div class="feedback-page">
  <h1>Send feedback</h1>

  {#if thanks}
    <div class="glass thanks-box">
      <p class="thanks-msg">Thanks for your feedback!</p>
      <a href="/" class="btn">Back to home</a>
    </div>
  {:else}
    <form class="glass feedback-form" onsubmit={submit}>
      <label class="field-label" for="feedback-msg">Message</label>
      <textarea
        id="feedback-msg"
        class="input textarea"
        placeholder="Tell us what you think..."
        bind:value={message}
        maxlength={MAX_MESSAGE}
        rows="6"
        required
        disabled={submitting}
      ></textarea>
      <div class="char-count dim">{message.length} / {MAX_MESSAGE}</div>

      <label class="field-label" for="feedback-screenshot">Screenshot (optional)</label>
      <div class="file-row">
        <input
          id="feedback-screenshot"
          type="file"
          accept="image/*"
          onchange={onFileChange}
          bind:this={fileInputEl}
          disabled={submitting}
          class="file-input"
        />
        {#if screenshotFile}
          <span class="file-name dim">{screenshotFile.name}</span>
          <button type="button" class="btn btn-sm" onclick={clearFile} disabled={submitting}>
            Remove
          </button>
        {/if}
      </div>

      {#if errorMsg}
        <p class="error-msg">{errorMsg}</p>
      {/if}

      <div class="form-actions">
        <button type="submit" class="btn btn-primary" disabled={submitting || !message.trim()}>
          {submitting ? 'Sending...' : 'Send feedback'}
        </button>
        <a href="/" class="btn">Cancel</a>
      </div>
    </form>
  {/if}
</div>

<style>
  .feedback-page {
    max-width: 36rem;
    margin: 0 auto;
    padding: 1rem 0 3rem;
  }

  h1 {
    margin-bottom: 1.25rem;
    font-size: 1.5rem;
  }

  .feedback-form {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 1.5rem;
  }

  .field-label {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--text-dim);
    margin-top: 0.5rem;
  }

  .textarea {
    resize: vertical;
    min-height: 8rem;
    font-family: inherit;
    padding: 0.6rem 0.75rem;
  }

  .char-count {
    font-size: 0.78rem;
    text-align: right;
    margin-top: -0.25rem;
  }

  .file-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .file-input {
    font: inherit;
    font-size: 0.875rem;
    color: var(--text);
  }

  .file-name {
    font-size: 0.85rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 16rem;
  }

  .error-msg {
    color: var(--danger, #e57373);
    font-size: 0.875rem;
    margin: 0.25rem 0;
  }

  .form-actions {
    display: flex;
    gap: 0.75rem;
    margin-top: 0.75rem;
  }

  .thanks-box {
    padding: 2rem 1.5rem;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1rem;
  }

  .thanks-msg {
    font-size: 1.1rem;
    margin: 0;
  }
</style>
