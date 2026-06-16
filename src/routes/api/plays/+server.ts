import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { subsonicFor } from '$lib/server/subsonic';
import { recordPlay } from '$lib/server/plays';

// Logs a play to the Wrapped groundwork log. The client posts a trackId + source
// once a track has had sustained play; we resolve full metadata via getSong,
// record it, and mirror the play into Navidrome's own counts (best-effort).
export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const { trackId, source } = await request.json().catch(() => ({}));
  if (typeof trackId !== 'string' || !trackId) error(400, 'trackId is required');
  const src = typeof source === 'string' ? source : undefined;

  const client = subsonicFor(locals.user);
  try {
    const song = await client.getSong(trackId);
    recordPlay(getDb(), locals.user.id, song, src);
    client.scrobble(trackId, { submission: true }).catch(() => {});
  } catch {
    // Still log a minimal row so the play isn't lost if Navidrome is unreachable.
    recordPlay(getDb(), locals.user.id, { id: trackId } as never, src);
  }
  return json({ ok: true });
};
