import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const GET: RequestHandler = async ({ locals, params }) => {
  if (!locals.user) error(401);
  return json(await subsonicFor(locals.user).getArtist(params.id));
};
