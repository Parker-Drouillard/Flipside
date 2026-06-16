<script lang="ts">
  import { page } from '$app/state';
  import { toast, toastError } from '$lib/components/toast';
  import {
    REPORT_CATEGORIES,
    reportCategoryLabel,
    type ReportItemType
  } from '$lib/reports';

  interface Props {
    itemType: ReportItemType;
    itemId: string;
    itemName: string;
    onClose: () => void;
  }
  let { itemType, itemId, itemName, onClose }: Props = $props();

  const MAX_MESSAGE = 4000;

  let category = $state<string>(REPORT_CATEGORIES[0].value);
  let message = $state('');
  let imageFile: File | null = $state(null);
  let fileInputEl: HTMLInputElement | undefined = $state();
  let submitting = $state(false);

  function onFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    imageFile = input.files?.[0] ?? null;
  }
  function clearFile() {
    imageFile = null;
    if (fileInputEl) fileInputEl.value = '';
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !submitting) onClose();
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (submitting) return;
    submitting = true;

    const form = new FormData();
    // Notes are optional — if blank, the category label stands in as the message
    // so the stored feedback row is never empty.
    form.set('message', message.trim() || reportCategoryLabel(category));
    form.set('category', category);
    form.set('item_type', itemType);
    form.set('item_id', itemId);
    form.set('item_name', itemName);
    form.set('page', page.url.pathname);
    if (imageFile) form.set('screenshot', imageFile);

    try {
      const res = await fetch('/api/feedback', { method: 'POST', body: form });
      if (res.ok) {
        toast('Thanks — your report was sent.');
        onClose();
      } else {
        const body = await res.json().catch(() => ({}));
        toastError(body.message ?? `Could not send report (${res.status}).`);
      }
    } catch {
      toastError('Network error — please try again.');
    } finally {
      submitting = false;
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="report-overlay" onclick={() => { if (!submitting) onClose(); }} aria-hidden="true"></div>
<div class="report-modal glass-solid" role="dialog" aria-modal="true" aria-labelledby="report-title">
  <h2 id="report-title" class="report-title">Report a problem</h2>
  <p class="report-sub dim">
    {itemType === 'album' ? 'Album' : 'Song'}: <strong>{itemName}</strong>
  </p>

  <form class="report-form" onsubmit={submit}>
    <label class="field-label" for="report-category">What's wrong?</label>
    <select id="report-category" class="input" bind:value={category} disabled={submitting}>
      {#each REPORT_CATEGORIES as c (c.value)}
        <option value={c.value}>{c.label}</option>
      {/each}
    </select>

    <label class="field-label" for="report-message">Details (optional)</label>
    <textarea
      id="report-message"
      class="input textarea"
      placeholder="Add any details that would help us fix it…"
      bind:value={message}
      maxlength={MAX_MESSAGE}
      rows="4"
      disabled={submitting}
    ></textarea>

    <label class="field-label" for="report-image">Image (optional)</label>
    <div class="file-row">
      <input
        id="report-image"
        type="file"
        accept="image/*"
        onchange={onFileChange}
        bind:this={fileInputEl}
        disabled={submitting}
        class="file-input"
      />
      {#if imageFile}
        <span class="file-name dim">{imageFile.name}</span>
        <button type="button" class="btn btn-sm" onclick={clearFile} disabled={submitting}>Remove</button>
      {/if}
    </div>

    <div class="form-actions">
      <button type="submit" class="btn btn-primary" disabled={submitting}>
        {submitting ? 'Sending…' : 'Send report'}
      </button>
      <button type="button" class="btn" onclick={onClose} disabled={submitting}>Cancel</button>
    </div>
  </form>
</div>

<style>
  .report-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    z-index: 60;
  }
  .report-modal {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 61;
    width: min(94vw, 30rem);
    max-height: 90vh;
    overflow-y: auto;
    padding: 1.5rem;
    border-radius: var(--radius);
  }
  .report-title {
    margin: 0 0 0.25rem;
    font-size: 1.25rem;
  }
  .report-sub {
    margin: 0 0 1rem;
    font-size: 0.9rem;
  }
  .report-sub strong {
    color: var(--text);
    font-weight: 600;
  }
  .report-form {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .field-label {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--text-dim);
    margin-top: 0.5rem;
  }
  .textarea {
    resize: vertical;
    min-height: 5rem;
    font-family: inherit;
    padding: 0.6rem 0.75rem;
  }
  select.input {
    padding: 0.5rem 0.6rem;
    font: inherit;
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
    min-width: 0;
  }
  .file-name {
    font-size: 0.85rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 12rem;
  }
  .form-actions {
    display: flex;
    gap: 0.75rem;
    margin-top: 1rem;
  }
</style>
