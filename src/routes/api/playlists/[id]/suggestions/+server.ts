import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';
import { getDb } from '$lib/server/db';
import { isSharedSong } from '$lib/server/shared-pool';
import { suggest } from '$lib/server/suggest';

export const GET: RequestHandler = async ({ locals, params }) => {
  if (!locals.user) error(401);

  // Check user's suggestions preference
  const db = getDb();
  const userRow = db
    .prepare('SELECT suggestions_enabled FROM users WHERE id = ?')
    .get(locals.user.id) as { suggestions_enabled: number } | undefined;
  if (!userRow) error(401);

  if (userRow.suggestions_enabled === 0) {
    return json([]);
  }

  const subsonic = subsonicFor(locals.user);

  // Load the playlist; propagate 404 from subsonic naturally
  let playlist;
  try {
    playlist = await subsonic.getPlaylist(params.id);
  } catch {
    error(404, 'playlist not found');
  }

  const playlistSongs = playlist.song ?? [];

  // Sample the library and filter to shared-pool songs only
  const candidates = (await subsonic.getRandomSongs(300)).filter(isSharedSong);

  const suggestions = suggest(playlistSongs, candidates, 10);
  return json(suggestions);
};
