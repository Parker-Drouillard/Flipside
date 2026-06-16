import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { tokenHash } from '$lib/server/auth';
import { deviceLabel } from '$lib/server/device-label';

// Lists the current user's active (non-expired) sessions for the "Devices" page.
// The session making this request is flagged with `current: true` (matched by
// the token hash) so the UI can disable its own Revoke button.
export const GET: RequestHandler = async ({ locals, cookies }) => {
  if (!locals.user) error(401);
  const db = getDb();
  const token = cookies.get('session');
  const currentHash = token ? tokenHash(token) : null;

  const rows = db
    .prepare(
      `SELECT id, token_hash, device, last_seen_at, created_at
       FROM sessions
       WHERE user_id = ? AND expires_at > datetime('now')
       ORDER BY last_seen_at DESC`
    )
    .all(locals.user.id) as {
    id: number;
    token_hash: string;
    device: string | null;
    last_seen_at: string;
    created_at: string;
  }[];

  return json(
    rows.map((r) => ({
      id: r.id,
      label: deviceLabel(r.device),
      lastSeenAt: r.last_seen_at,
      createdAt: r.created_at,
      current: currentHash != null && r.token_hash === currentHash
    }))
  );
};
