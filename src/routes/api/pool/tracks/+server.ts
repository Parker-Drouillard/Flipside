import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { subsonicFor } from '$lib/server/subsonic';
import { listSharedTracks } from '$lib/server/pool-browse';

// Flat playable track list for the whole shared pool — backs Play-all / Shuffle.
export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.user) error(401);
  const songs = await listSharedTracks(getDb(), subsonicFor(locals.user));
  return json({ songs });
};
