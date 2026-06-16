import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const POST: RequestHandler = async ({ locals, params, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  // Accept a single trackId (existing) or a trackIds[] for bulk album adds.
  const single = String(body.trackId ?? '').trim();
  const many = Array.isArray(body.trackIds)
    ? body.trackIds.map((x: unknown) => String(x ?? '').trim()).filter(Boolean)
    : [];
  const ids = single ? [single] : many;
  if (ids.length === 0) error(400, 'trackId or trackIds required');
  const client = subsonicFor(locals.user);
  for (const id of ids) await client.addToPlaylist(params.id, id);
  return json({ ok: true, added: ids.length });
};

export const DELETE: RequestHandler = async ({ locals, params, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const index = Number(body.index);
  if (!Number.isInteger(index) || index < 0) error(400, 'index must be a non-negative integer');
  await subsonicFor(locals.user).removeFromPlaylist(params.id, index);
  return json({ ok: true });
};
