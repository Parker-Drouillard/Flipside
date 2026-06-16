import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const GET: RequestHandler = async ({ locals, params }) => {
  if (!locals.user) error(401);
  return json(await subsonicFor(locals.user).getPlaylist(params.id));
};

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const name = String(body.name ?? '').trim().slice(0, 80);
  if (!name) error(400, 'name required');
  await subsonicFor(locals.user).renamePlaylist(params.id, name);
  return json({ ok: true });
};

export const DELETE: RequestHandler = async ({ locals, params }) => {
  if (!locals.user) error(401);
  await subsonicFor(locals.user).deletePlaylist(params.id);
  return json({ ok: true });
};
