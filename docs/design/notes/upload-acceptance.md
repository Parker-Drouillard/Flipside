# Upload Acceptance Checklist

Manual release gate for the resumable (tus) upload feature. The unit suites cover
finalize + tus hooks, and a tiny mp3 round-trip is in the e2e smoke suite
(`e2e/upload.spec.ts`). The items below need a real Cloudflare-tunnel deployment and
a large file, so they cannot run in CI — verify them on the live box before relying
on big uploads.

Run on the public URL (e.g. `https://music.example.com`), not a LAN/VPN bookmark.

---

## 1. Large single file past the 100 MB edge cap

- [ ] Upload one file larger than 100 MB (e.g. a hi-res FLAC or a >100 MB mp3).
- **Pass:** Progresses past 100% in chunks and lands as "done"; the track appears in
  the library after the scan. (Before this feature, Cloudflare rejected it at the edge.)
- **Fail:** Stalls at ~100 MB, 413 from Cloudflare, or never finalizes.

## 2. Multi-GB file is memory-safe

- [ ] Upload a multi-GB file (audiobook-sized). Watch the companion container's memory
  (`docker stats flipside-companion-blue-1`) during the upload and finalize.
- **Pass:** Container RSS stays flat (no spike proportional to file size); the file files
  correctly. The build/runtime heap cap is 1536 MB — a buffered approach would OOM here.
- **Fail:** Memory balloons toward the file size, or the container is OOM-killed.

## 3. Resume after a forced disconnect

- [ ] Start a large upload. Mid-transfer, kill connectivity (toggle airplane mode / drop
  Wi-Fi) for ~20s, then restore it.
- **Pass:** The upload resumes from roughly where it left off (not from 0%) and completes.
- **Fail:** Restarts from 0%, or errors out permanently.

## 4. Resume across a page reload / PWA restart

- [ ] Start a large upload. Reload the page (or background+reopen the PWA) mid-transfer.
  Re-select the same file when prompted.
- **Pass:** tus finds the prior offset and resumes rather than re-sending all bytes.
- **Fail:** Re-uploads the whole file from 0%.

## 5. Folder upload

- [ ] Drag a folder (or use "Choose folder") containing several tracks across subfolders.
- **Pass:** Every audio file is enqueued and uploads (3 at a time); each files into its
  tag-derived Artist/Album path. Non-audio files are rejected individually without
  aborting the batch.
- **Fail:** Subfolders are missed, the batch stalls, or one bad file kills the queue.

## 6. Incomplete uploads stay out of the library

- [ ] After interrupted/abandoned uploads, check `MUSIC_ROOT/.uploads-incoming` exists with
  an empty `.ndignore`, and confirm Navidrome (0.61.1) does NOT index in-flight files
  (drop a probe and run a scan if unsure).
- **Pass:** In-progress files never appear in anyone's library; abandoned uploads are swept
  within 24h (TTL) by the hourly cleanup.
- **Fail:** Partial files show up as tracks, or `.uploads-incoming` is scanned.

## 7. Tagging + quota still enforced

- [ ] Upload an untagged mp3 (expect the tag-fix form), then retry with tags. Upload past
  your quota (expect a clear "quota exceeded").
- **Pass:** Untagged → tag form → retry succeeds; over-quota is rejected with no file left
  behind and `used_bytes` unchanged.
- **Fail:** Untagged files file with no tags, or quota is bypassed.
