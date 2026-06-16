import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const GET: RequestHandler = async ({ locals, url }) => {
  if (!locals.user) error(401);
  const q = (url.searchParams.get('q') ?? '').trim();
  if (q.length < 2) return json({});
  return json(await subsonicFor(locals.user).search(q));
};
