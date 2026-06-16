import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { subsonicFor } from '$lib/server/subsonic';
import { shareTrack } from '$lib/server/shared-pool';
import { ensurePersonalLibrary } from '$lib/server/provision';
import { ndAdmin } from '$lib/server/nd-admin';

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const trackId = String(body.trackId ?? '');
  if (!trackId) error(400, 'trackId required');

  const db = getDb();
  const user = locals.user;

  // Lazy-provision personal library for wizard-created admins who skipped the
  // normal member provisioning path.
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

  const song = await subsonicFor(user).getSong(trackId);
  try {
    const r = shareTrack(db, user.id, song);
    return json({ ok: true, duplicate: r.duplicate });
  } catch (e: any) {
    const msg = String(e?.message ?? '');
    if (msg.includes('quota')) error(413, msg);
    if ((e as any)?.code === 'ENOENT') error(404, 'file not found in the music library');
    if (msg.includes('no personal library')) error(400, 'your account has no personal library folder');
    if (msg.includes('only share songs from your own library')) error(403, msg);
    if (
      msg.includes('not in the shared pool') ||
      msg.includes('no path') ||
      msg.includes('outside the music tree') ||
      msg.includes('invalid path')
    ) error(400, msg);
    if (msg.includes('path')) error(400, msg);
    throw e;
  }
};
