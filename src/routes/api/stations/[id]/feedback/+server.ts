import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { recordFeedback, retractFeedback, type FeedbackAction } from '$lib/server/stations';

const ACTIONS = new Set<FeedbackAction>(['like', 'dislike', 'skip', 'completed']);
const VOTE_ACTIONS = new Set<'like' | 'dislike'>(['like', 'dislike']);

export const POST: RequestHandler = async ({ locals, params, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const action = body.action as FeedbackAction;
  const trackId = String(body.trackId ?? '');
  if (!trackId || !ACTIONS.has(action)) error(400, 'trackId and a valid action are required');
  try {
    recordFeedback(getDb(), locals.user.id, Number(params.id), {
      trackId,
      action,
      mbid: typeof body.mbid === 'string' ? body.mbid : null,
      artist: typeof body.artist === 'string' ? body.artist : null,
      title: typeof body.title === 'string' ? body.title : null,
      album: typeof body.album === 'string' ? body.album : null,
      genre: typeof body.genre === 'string' ? body.genre : null,
      year: typeof body.year === 'number' && Number.isFinite(body.year) ? body.year : null
    });
  } catch {
    error(404, 'station not found');
  }
  return json({ ok: true });
};

export const DELETE: RequestHandler = async ({ locals, params, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const action = body.action as 'like' | 'dislike';
  const trackId = String(body.trackId ?? '');
  if (!trackId || !VOTE_ACTIONS.has(action)) error(400, 'trackId and a valid vote action are required');
  let removed: boolean;
  try {
    removed = retractFeedback(getDb(), locals.user.id, Number(params.id), trackId, action);
  } catch {
    error(404, 'station not found');
  }
  return json({ ok: removed });
};
