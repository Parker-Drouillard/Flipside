import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';
import { collectMixTracks, MIX_MAX_ALBUMS } from '$lib/server/mixes';

/**
 * Materialise a "Made-for-You" mix into a playable track list.
 *
 * Body: { albumIds: string[] }  (capped to MIX_MAX_ALBUMS)
 * Response: SubsonicSong[] — the albums' songs, deduped and capped. The client
 * shuffles on play, so order here is left as-is. Albums that fail to resolve are
 * skipped rather than failing the whole request.
 */
export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const albumIds = Array.isArray(body.albumIds)
    ? body.albumIds.map((x: unknown) => String(x)).filter(Boolean).slice(0, MIX_MAX_ALBUMS)
    : [];
  if (!albumIds.length) error(400, 'albumIds required');

  const client = subsonicFor(locals.user);
  const albums = await Promise.all(albumIds.map((id: string) => client.getAlbum(id).catch(() => null)));
  return json(collectMixTracks(albums));
};
