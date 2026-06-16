import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';

// Revoke (sign out) one of the current user's sessions. Ownership is enforced by
// scoping the DELETE to the caller's user_id — a session belonging to another
// user (or a non-existent id) deletes nothing and returns 404.
export const DELETE: RequestHandler = async ({ locals, params }) => {
  if (!locals.user) error(401);
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) error(400, 'invalid session id');
  const db = getDb();
  const r = db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run(id, locals.user.id);
  if (r.changes === 0) error(404, 'session not found');
  return json({ ok: true });
};
