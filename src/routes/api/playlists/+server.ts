import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.user) error(401);
  return json(await subsonicFor(locals.user).getPlaylists());
};

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const name = String(body.name ?? '').trim().slice(0, 80);
  if (!name) error(400, 'name required');
  const playlist = await subsonicFor(locals.user).createPlaylist(name);
  return json(playlist, { status: 201 });
};
