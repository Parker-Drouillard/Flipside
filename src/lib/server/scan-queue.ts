import { SubsonicClient } from './subsonic';

let scanQueued = false;

/** Debounce: many files in one batch → one incremental scan after 3 s. */
export function queueScan(): void {
  if (scanQueued) return;
  scanQueued = true;
  setTimeout(() => {
    scanQueued = false;
    const { ND_ADMIN_USER, ND_ADMIN_PASS, NAVIDROME_URL } = process.env;
    if (!ND_ADMIN_USER || !ND_ADMIN_PASS) return;
    new SubsonicClient(NAVIDROME_URL ?? 'http://localhost:4533', ND_ADMIN_USER, ND_ADMIN_PASS)
      .startScan()
      .catch((e) => console.error('scan trigger failed:', e?.message ?? e));
  }, 3000);
}
