/**
 * One-shot repair for CD ingestion. Discs that previously failed to ingest
 * (malformed sidecar set aside as `.ingest.json.bad`, or already consumed as
 * `.ingest.json.done`) are renamed back to `.ingest.json` and re-swept with the
 * current logic, then the membership index is rebuilt. Idempotent: re-running
 * skips tracks already recorded (ingestAlbum de-dups by exact path).
 */
import { readdirSync, renameSync } from 'node:fs';
import { join, normalize } from 'node:path';
import type { Db } from './db';
import { processIngestSidecars } from './ingest';
import { rebuildMembership } from './pool-membership';
import type { SubsonicClient } from './subsonic';

function musicRoot(): string {
  return process.env.MUSIC_ROOT ?? '/music';
}

const RESTORE_RE = /\.ingest\.json\.(bad|done)$/;

/** Find `.ingest.json.bad` (+ `.done` when includeDone) under shared/. */
function findRestorable(root: string, includeDone: boolean): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && (e.name === '.ingest.json.bad' || (includeDone && e.name === '.ingest.json.done')))
        out.push(full);
    }
  };
  walk(join(normalize(root), 'shared'));
  return out;
}

/** Rename matching set-aside sidecars back to `.ingest.json`. Returns the restored paths. */
export function restoreSidecars(root: string, opts: { includeDone: boolean }): string[] {
  const restored: string[] = [];
  for (const full of findRestorable(root, opts.includeDone)) {
    const target = full.replace(RESTORE_RE, '.ingest.json');
    try { renameSync(full, target); restored.push(target); } catch { /* best-effort */ }
  }
  return restored;
}

export interface BackfillResult {
  restored: number;
  processed: number;
  inserted: number;
  skipped: number;
  failed: number;
  dryRun: boolean;
}

/** Restore failed/consumed sidecars, re-sweep, and rebuild membership. */
export async function runBackfill(
  db: Db,
  client: SubsonicClient,
  opts: { dryRun?: boolean; includeDone?: boolean } = {}
): Promise<BackfillResult> {
  const root = musicRoot();
  const includeDone = opts.includeDone ?? true;

  if (opts.dryRun) {
    const restorable = findRestorable(root, includeDone).length;
    return { restored: restorable, processed: 0, inserted: 0, skipped: 0, failed: 0, dryRun: true };
  }

  const restored = restoreSidecars(root, { includeDone });
  const sweep = processIngestSidecars(db);
  await rebuildMembership(db, client);
  return {
    restored: restored.length,
    processed: sweep.processed,
    inserted: sweep.inserted,
    skipped: sweep.skipped,
    failed: sweep.failed,
    dryRun: false
  };
}
