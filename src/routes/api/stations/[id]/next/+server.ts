import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { subsonicFor } from '$lib/server/subsonic';
import { nextTrack } from '$lib/server/engine';

export const GET: RequestHandler = async ({ locals, params }) => {
  if (!locals.user) error(401);
  const song = await nextTrack(getDb(), locals.user.id, Number(params.id), subsonicFor(locals.user));
  if (!song) error(404, 'no playable track (station missing or library empty)');
  return json(song);
};
