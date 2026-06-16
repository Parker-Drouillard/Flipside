import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

// Native Navidrome stars (per-user annotations) back the "Liked Songs" / heart
// feature. star/unstar/getStarred2 are scoped to the logged-in user's own
// Subsonic account, so one member's likes never affect another's.

/** List the current user's starred song AND album ids (to seed the client
 *  store). Albums are starrable too — the quick-like heart on shared-pool album
 *  cards stars the album id, so it must round-trip on reload. star/unstar share
 *  one Subsonic endpoint regardless of entity type, so ids can live in one set. */
export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.user) error(401);
  const starred = await subsonicFor(locals.user).getStarred2();
  const ids = [...(starred.song ?? []), ...(starred.album ?? [])].map((s) => s.id);
  return json({ ids });
};

/** Star a song. Body: { id }. */
export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const { id } = await request.json().catch(() => ({}));
  if (typeof id !== 'string' || !id) error(400, 'id is required');
  await subsonicFor(locals.user).star(id);
  return json({ ok: true });
};

/** Unstar a song. Body: { id }. */
export const DELETE: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const { id } = await request.json().catch(() => ({}));
  if (typeof id !== 'string' || !id) error(400, 'id is required');
  await subsonicFor(locals.user).unstar(id);
  return json({ ok: true });
};
