import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const GET: RequestHandler = async ({ params, locals }) => {
  if (!locals.user) error(401, 'Not signed in');
  const lyrics = await subsonicFor(locals.user).getLyricsBySongId(params.id);
  return json(lyrics);
};
