import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.user) error(401);
  const songs = await subsonicFor(locals.user).getRandomSongs(1);
  const song = songs[0] ?? null;
  if (!song) error(404, 'no songs available');
  return json(song);
};
