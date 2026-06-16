import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db';

const PREFIX = 'companion-';

/** Online snapshot via better-sqlite3's backup API. Returns the snapshot path. */
export async function runBackup(db: Db, backupDir: string): Promise<string> {
  mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
  const out = join(backupDir, `${PREFIX}${stamp}.db`);
  await db.backup(out);
  return out;
}

export function pruneBackups(backupDir: string, keep: number): void {
  const backups = readdirSync(backupDir)
    .filter((f) => f.startsWith(PREFIX) && f.endsWith('.db'))
    .sort(); // ISO stamps sort chronologically
  for (const f of backups.slice(0, Math.max(0, backups.length - keep))) {
    unlinkSync(join(backupDir, f));
  }
}

let started = false;

/** Nightly backups; first run shortly after boot. Idempotent. */
export function startBackupScheduler(db: Db): void {
  if (started || process.env.BACKUP_DIR === '') return; // empty string disables
  started = true;
  const dir = process.env.BACKUP_DIR ?? './data/backups';
  const keep = Number(process.env.BACKUP_KEEP ?? '7') || 7;
  const tick = () =>
    runBackup(db, dir)
      .then(() => pruneBackups(dir, keep))
      .catch((e) => console.error('backup failed:', e?.message ?? e));
  setTimeout(tick, 60_000).unref?.();
  setInterval(tick, 24 * 3600_000).unref?.();
}
