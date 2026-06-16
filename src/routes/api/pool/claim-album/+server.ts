import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { subsonicFor } from '$lib/server/subsonic';
import { claimTrack } from '$lib/server/shared-pool';
import { ensurePersonalLibrary } from '$lib/server/provision';
import { ndAdmin } from '$lib/server/nd-admin';

/**
 * Claim every track of a shared-pool album into the caller's personal library.
 *
 * Body: { albumId: string }
 * Response: { claimed: number, skipped: number, failed: number }
 *
 * Resilient (mirrors share-library): one track failing — including hitting the
 * quota — does not abort the rest of the album. "skipped" counts tracks already
 * in the user's library; "failed" counts everything else (quota, missing file,
 * etc). A 401 is returned when unauthenticated.
 */
export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const albumId = String(body.albumId ?? '');
  if (!albumId) error(400, 'albumId required');

  const db = getDb();
  const user = locals.user;

  // Lazy-provision personal library for wizard-created admins (mirrors /claim).
  if (user.role === 'admin') {
    const row = db.prepare('SELECT library_path FROM users WHERE id = ?').get(user.id) as { library_path: string | null } | undefined;
    if (!row?.library_path) {
      try {
        await ensurePersonalLibrary(db, ndAdmin(), user);
      } catch (e: any) {
        error(500, `Could not provision personal library: ${e?.message ?? 'unknown error'}`);
      }
    }
  }

  const client = subsonicFor(user);
  let songs;
  try {
    songs = (await client.getAlbum(albumId)).song ?? [];
  } catch {
    error(404, 'album not found');
  }

  let claimed = 0, skipped = 0, failed = 0;
  for (const song of songs) {
    try {
      claimTrack(db, user.id, song);
      claimed++;
    } catch (e: any) {
      const msg = String(e?.message ?? '');
      if (msg.includes('already in your library')) skipped++;
      else failed++;
    }
  }

  return json({ claimed, skipped, failed });
};
