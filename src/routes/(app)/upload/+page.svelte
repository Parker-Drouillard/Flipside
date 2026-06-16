<script lang="ts">
  import Icon from '$lib/components/Icon.svelte';
  import * as tus from 'tus-js-client';
  import { toastError } from '$lib/components/toast';

  interface Item {
    id: number;
    file: File;
    relativePath?: string;
    status: 'pending' | 'uploading' | 'paused' | 'done' | 'needs-tags' | 'error';
    progress: number; // 0..1
    message?: string;
    title?: string; artist?: string; album?: string;
    upload?: tus.Upload;
    noResume?: boolean; // set on a tag-retry so we re-upload fresh instead of resuming
  }

  const CHUNK = 64 * 1024 * 1024; // stay well under Cloudflare's 100 MB per-request cap
  const CONCURRENCY = 3;

  let items = $state<Item[]>([]);
  let dest = $state<'personal' | 'shared'>('personal');
  let dragOver = $state(false);
  let started = $state(false); // lock the destination once any upload has begun
  let nextId = 0;

  let totalBytes = $derived(items.reduce((s, i) => s + i.file.size, 0));
  let sentBytes = $derived(items.reduce((s, i) => s + i.file.size * i.progress, 0));
  let overall = $derived(totalBytes ? sentBytes / totalBytes : 0);
  let active = $derived(items.some((i) => i.status === 'uploading' || i.status === 'pending'));

  function enqueue(file: File, relativePath?: string) {
    items = [...items, { id: nextId++, file, relativePath, status: 'pending', progress: 0 }];
  }

  function addFiles(list: FileList | null) {
    if (!list) return;
    for (const f of list) enqueue(f, f.webkitRelativePath || undefined);
  }

  // Set webkitdirectory imperatively to avoid a non-standard-attribute type error.
  function asDirectoryPicker(node: HTMLInputElement) {
    node.webkitdirectory = true;
  }

  async function addDropped(dt: DataTransfer) {
    const entries = Array.from(dt.items)
      .map((it) => (it as any).webkitGetAsEntry?.())
      .filter(Boolean);
    if (!entries.length) { addFiles(dt.files); return; }
    for (const entry of entries) await walkEntry(entry, '');
  }

  function walkEntry(entry: any, prefix: string): Promise<void> {
    return new Promise((resolve) => {
      if (entry.isFile) {
        entry.file((f: File) => { enqueue(f, prefix + entry.name); resolve(); });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const collected: any[] = [];
        const readBatch = () =>
          reader.readEntries(async (batch: any[]) => {
            if (!batch.length) {
              for (const e of collected) await walkEntry(e, prefix + entry.name + '/');
              resolve();
            } else {
              collected.push(...batch);
              readBatch();
            }
          }, () => resolve());
        readBatch();
      } else resolve();
    });
  }

  function buildUpload(item: Item): tus.Upload {
    const metadata: Record<string, string> = { filename: item.file.name, dest };
    if (item.relativePath) metadata.relativePath = item.relativePath;
    if (item.title) metadata.title = item.title;
    if (item.artist) metadata.artist = item.artist;
    if (item.album) metadata.album = item.album;
    return new tus.Upload(item.file, {
      endpoint: '/api/upload/tus',
      chunkSize: CHUNK,
      retryDelays: [0, 3000, 10000, 30000],
      removeFingerprintOnSuccess: true,
      metadata,
      onProgress: (sent, total) => { item.progress = total ? sent / total : 0; },
      onSuccess: () => { item.status = 'done'; item.progress = 1; item.upload = undefined; pump(); },
      onError: (err) => { onUploadError(item, err); item.upload = undefined; pump(); }
    });
  }

  function onUploadError(item: Item, err: unknown) {
    let code = '';
    try {
      const body = (err as any)?.originalResponse?.getBody?.();
      if (body) code = JSON.parse(body).code ?? '';
    } catch { /* non-JSON error body */ }
    if (code === 'TAGS_MISSING') {
      item.status = 'needs-tags';
      item.message = 'Missing tags — fill them in:';
    } else if (code === 'QUOTA') {
      item.status = 'error';
      item.message = 'Quota exceeded.';
      toastError('Upload failed: quota exceeded');
    } else if (code === 'TAGS_UNFIXABLE' || code === 'TAGS_TOO_LARGE_TO_FIX') {
      item.status = 'error';
      item.message = 'Tag this file locally and re-upload.';
    } else {
      item.status = 'error';
      item.message = 'Upload failed.';
    }
  }

  function startItem(item: Item) {
    started = true;
    item.status = 'uploading';
    item.message = undefined;
    const up = buildUpload(item);
    item.upload = up;
    if (item.noResume) { up.start(); return; }
    // Resume an interrupted upload (e.g. after a page reload) from the server offset.
    up.findPreviousUploads()
      .then((prev) => { if (prev.length) up.resumeFromPreviousUpload(prev[0]); up.start(); })
      .catch(() => up.start());
  }

  // Keep CONCURRENCY uploads in flight; promote pending items as slots free up.
  function pump() {
    let free = CONCURRENCY - items.filter((i) => i.status === 'uploading').length;
    for (const item of items) {
      if (free <= 0) break;
      if (item.status === 'pending') { startItem(item); free--; }
    }
  }

  function uploadAll() { pump(); }

  function pauseItem(item: Item) {
    if (item.upload) { item.upload.abort(); item.status = 'paused'; pump(); }
  }

  function resumeItem(item: Item) {
    if (item.upload) { item.status = 'uploading'; item.upload.start(); }
  }

  function retry(item: Item) {
    item.noResume = true; // re-upload fresh so the new tags are applied
    item.progress = 0;
    item.status = 'pending';
    pump();
  }

  function removeItem(item: Item) {
    item.upload?.abort();
    items = items.filter((i) => i.id !== item.id);
    pump();
  }
</script>

<h1>Upload music</h1>

<div class="glass options">
  <label><input type="radio" bind:group={dest} value="personal" disabled={started} /> My library</label>
  <label><input type="radio" bind:group={dest} value="shared" disabled={started} /> Shared pool</label>
</div>

<div
  class="glass drop {dragOver ? 'over' : ''}"
  role="button" tabindex="0"
  ondragover={(e) => { e.preventDefault(); dragOver = true; }}
  ondragleave={() => (dragOver = false)}
  ondrop={(e) => { e.preventDefault(); dragOver = false; if (e.dataTransfer) addDropped(e.dataTransfer); }}
>
  <p>Drop audio files or a folder here, or</p>
  <div class="pickers">
    <label class="btn btn-primary">
      <Icon name="plus" size={16} /> Choose files
      <input type="file" accept=".mp3,.flac,.m4a,.ogg,.opus,audio/*" multiple hidden
        onchange={(e) => addFiles((e.target as HTMLInputElement).files)} />
    </label>
    <label class="btn">
      <Icon name="library" size={16} /> Choose folder
      <input type="file" multiple hidden use:asDirectoryPicker
        onchange={(e) => addFiles((e.target as HTMLInputElement).files)} />
    </label>
  </div>
</div>

{#if items.length}
  <div class="aggregate glass">
    <div class="bar"><div class="fill" style="width:{Math.round(overall * 100)}%"></div></div>
    <span class="dim">{Math.round(overall * 100)}% · {items.filter((i) => i.status === 'done').length}/{items.length} done</span>
  </div>

  <div class="list">
    {#each items as item (item.id)}
      <div class="glass row">
        <div class="rowtop">
          <span class="truncate" style="flex:1" title={item.relativePath ?? item.file.name}>{item.relativePath ?? item.file.name}</span>
          <span class="dim status">
            {#if item.status === 'uploading'}{Math.round(item.progress * 100)}%{:else}{item.status}{/if}
          </span>
          {#if item.status === 'uploading'}
            <button class="iconbtn" title="Pause" onclick={() => pauseItem(item)}><Icon name="pause" size={16} /></button>
          {:else if item.status === 'paused'}
            <button class="iconbtn" title="Resume" onclick={() => resumeItem(item)}><Icon name="play" size={16} /></button>
          {/if}
          {#if item.status !== 'done'}
            <button class="iconbtn" title="Remove" onclick={() => removeItem(item)}><Icon name="trash" size={16} /></button>
          {/if}
        </div>

        {#if item.status === 'uploading' || item.status === 'paused'}
          <div class="bar"><div class="fill" style="width:{Math.round(item.progress * 100)}%"></div></div>
        {/if}

        {#if item.status === 'needs-tags'}
          <div class="fix">
            <input class="input" placeholder="Title" bind:value={item.title} />
            <input class="input" placeholder="Artist" bind:value={item.artist} />
            <input class="input" placeholder="Album (optional)" bind:value={item.album} />
            <button class="btn" onclick={() => retry(item)}><Icon name="refresh" size={14} /> Retry</button>
          </div>
        {/if}

        {#if item.message && item.status === 'error'}<span class="err">{item.message}</span>{/if}
      </div>
    {/each}
  </div>

  <button class="btn btn-primary" onclick={uploadAll} disabled={!active} style="margin-top:1rem">Upload all</button>
  <p class="dim">Large files upload in chunks and resume automatically if your connection drops. New music appears in your library a minute or two after the scan finishes.</p>
{/if}

<style>
  .options { display: flex; gap: 1.5rem; padding: 0.75rem 1rem; margin-bottom: 1rem; max-width: 34rem; }
  .drop { padding: 2.5rem; text-align: center; max-width: 34rem; border-style: dashed; }
  .drop.over { border-color: var(--accent); background: var(--accent-soft); }
  .pickers { display: flex; gap: 0.6rem; justify-content: center; flex-wrap: wrap; margin-top: 0.5rem; }
  .aggregate { display: flex; align-items: center; gap: 0.75rem; padding: 0.6rem 0.9rem; margin-top: 1rem; max-width: 34rem; }
  .aggregate .bar { flex: 1; }
  .list { display: flex; flex-direction: column; gap: 0.5rem; margin-top: 0.75rem; max-width: 34rem; }
  .row { display: flex; flex-direction: column; gap: 0.5rem; padding: 0.5rem 0.75rem; }
  .rowtop { display: flex; align-items: center; gap: 0.6rem; }
  .status { min-width: 3.2rem; text-align: right; }
  .bar { height: 6px; border-radius: 999px; background: var(--accent-soft); overflow: hidden; }
  .fill { height: 100%; background: var(--accent); transition: width 0.2s ease; }
  .fix { display: flex; gap: 0.4rem; flex-wrap: wrap; }
  .err { color: var(--danger); }
  .iconbtn { background: none; border: none; color: var(--text-dim); cursor: pointer; padding: 0.2rem; display: inline-flex; }
  .iconbtn:hover { color: var(--accent); }
</style>
