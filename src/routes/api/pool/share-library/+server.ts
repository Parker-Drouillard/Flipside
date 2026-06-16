import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { subsonicFor } from '$lib/server/subsonic';
import { ensurePersonalLibrary } from '$lib/server/provision';
import { ndAdmin } from '$lib/server/nd-admin';
import type { SessionUser } from '$lib/server/auth';
import { PAGE, isLibraryShareRunning, dispatchLibraryShare } from '$lib/server/share-library-job';

export const POST: RequestHandler = async ({ locals }) => {
  if (!locals.user) error(401);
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

  if (isLibraryShareRunning(user.id)) error(409, 'a library share is already running for your account');

  const client = subsonicFor(user);

  // Best-effort estimate of how many songs we'll touch (sum of album songCounts).
  let estimated = 0;
  try {
    let offset = 0;
    for (;;) {
      const albums = await client.getAlbumList('alphabeticalByName', PAGE, offset);
      if (albums.length === 0) break;
      for (const a of albums) estimated += a.songCount ?? 0;
      offset += PAGE;
    }
  } catch {
    estimated = 0; // estimate is non-authoritative
  }

  // Fire-and-respond: run the job detached from this request.
  const u: SessionUser = user;
  dispatchLibraryShare(u, client);

  return json({ started: true, estimated }, { status: 202 });
};
