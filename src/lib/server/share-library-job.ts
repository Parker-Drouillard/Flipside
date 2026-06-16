import { getDb } from '$lib/server/db';
import { subsonicFor, type SubsonicClient } from '$lib/server/subsonic';
import { shareTrack } from '$lib/server/shared-pool';
import { ensurePersonalLibrary } from '$lib/server/provision';
import { ndAdmin } from '$lib/server/nd-admin';
import { audit } from '$lib/server/invites';
import type { SessionUser } from '$lib/server/auth';

export const PAGE = 60;

/** Per-user in-flight guard: one library-share job per user at a time. */
const inFlight = new Set<number>();

export function isLibraryShareRunning(userId: number): boolean {
  return inFlight.has(userId);
}

/**
 * Walks the user's accessible albums alphabetically, sharing every song into
 * the pool, sequentially. Stops cleanly on a quota error (the OWNER may exceed
 * their quota sharing the house collection) and always audits the outcome.
 */
export async function runLibraryShare(userId: number, username: string, client: SubsonicClient): Promise<void> {
  const db = getDb();
  let shared = 0, dup = 0, failed = 0, processed = 0;
  let stoppedForQuota = false;

  try {
    let offset = 0;
    outer: for (;;) {
      const albums = await client.getAlbumList('alphabeticalByName', PAGE, offset);
      if (albums.length === 0) break;
      for (const a of albums) {
        let songs;
        try {
          songs = (await client.getAlbum(a.id)).song ?? [];
        } catch {
          continue; // skip an album we cannot load
        }
        for (const song of songs) {
          try {
            const r = shareTrack(db, userId, song);
            if (r.duplicate) dup++; else shared++;
          } catch (e: any) {
            if (String(e?.message ?? '').includes('quota')) {
              stoppedForQuota = true;
              break outer;
            }
            failed++;
          }
          processed++;
          if (processed % 25 === 0) {
            console.log(`pool.share-library[${username}]: processed ${processed} (shared ${shared} dup ${dup} failed ${failed})`);
          }
        }
      }
      offset += PAGE;
    }
  } finally {
    inFlight.delete(userId);
    const detail = `shared ${shared} dup ${dup} failed ${failed}${stoppedForQuota ? ' (stopped: quota reached)' : ''}`;
    console.log(`pool.share-library[${username}]: done — ${detail}`);
    try {
      audit(db, username, 'pool.share-library', detail);
    } catch { /* best-effort audit */ }
  }
}

/** Lazy-provision a personal library for wizard-created admins (mirrors /share). */
async function ensureLibrary(user: SessionUser): Promise<void> {
  const db = getDb();
  if (user.role === 'admin') {
    const row = db.prepare('SELECT library_path FROM users WHERE id = ?').get(user.id) as { library_path: string | null } | undefined;
    if (!row?.library_path) await ensurePersonalLibrary(db, ndAdmin(), user);
  }
}

/**
 * Mark a user's share as in-flight and run the job detached. Caller is
 * responsible for the in-flight check; this always adds the guard.
 */
export function dispatchLibraryShare(user: SessionUser, client: SubsonicClient): void {
  inFlight.add(user.id);
  void runLibraryShare(user.id, user.username, client).catch((e) => {
    console.error(`pool.share-library[${user.username}]: crashed`, e);
    inFlight.delete(user.id);
  });
}

/**
 * Kick off a detached one-time bulk library share for a user, honoring the
 * per-user in-flight guard. Returns false if a share is already running.
 *
 * Used by the account PATCH handler when `share_library_auto` flips off → on.
 * Best-effort: any failure to provision/resolve the user's library is swallowed
 * so a fire-and-forget caller never throws.
 */
export async function startLibraryShare(user: SessionUser): Promise<boolean> {
  try {
    await ensureLibrary(user);
    if (inFlight.has(user.id)) return false;
    dispatchLibraryShare(user, subsonicFor(user));
    return true;
  } catch (e) {
    console.error(`pool.share-library[${user.username}]: failed to start`, e);
    return false;
  }
}
