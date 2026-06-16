import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { subsonicFor } from '$lib/server/subsonic';
import { shareTrack } from '$lib/server/shared-pool';
import { ensurePersonalLibrary } from '$lib/server/provision';
import { ndAdmin } from '$lib/server/nd-admin';
import type { SubsonicSong } from '$lib/server/subsonic';

const MAX_SONGS = 500;

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const kind = body.kind === 'album' || body.kind === 'playlist' ? body.kind : null;
  const id = String(body.id ?? '');
  if (!kind) error(400, "kind must be 'album' or 'playlist'");
  if (!id) error(400, 'id required');

  const db = getDb();
  const user = locals.user;

  // Lazy-provision personal library for wizard-created admins (mirrors /share).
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
  let songs: SubsonicSong[];
  try {
    songs = kind === 'album'
      ? (await client.getAlbum(id)).song ?? []
      : (await client.getPlaylist(id)).song ?? [];
  } catch (e: any) {
    error(404, `could not load ${kind}: ${e?.message ?? 'unknown error'}`);
  }

  if (songs.length > MAX_SONGS) error(413, `collection has ${songs.length} songs; the maximum for a bulk share is ${MAX_SONGS}`);

  let shared = 0;
  let duplicates = 0;
  let failed = 0;
  let quotaBlocked = 0;
  let firstError: string | null = null;

  for (let i = 0; i < songs.length; i++) {
    try {
      const r = shareTrack(db, user.id, songs[i]);
      if (r.duplicate) duplicates++;
      else shared++;
    } catch (e: any) {
      const msg = String(e?.message ?? '');
      if (msg.includes('quota')) {
        // Out of quota — stop early and mark every remaining song as blocked.
        quotaBlocked = songs.length - i;
        break;
      }
      failed++;
      if (!firstError) firstError = msg;
      console.error(`[pool] bulk share failed for "${songs[i]?.title ?? songs[i]?.id}":`, msg);
    }
  }

  return json({ shared, duplicates, failed, quotaBlocked, firstError });
};
