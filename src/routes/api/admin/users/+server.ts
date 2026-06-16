import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';

export const GET: RequestHandler = async ({ locals }) => {
  requireAdmin(locals.user);
  const db = getDb();
  const users = db
    .prepare(
      'SELECT id, username, role, quota_bytes, used_bytes, created_at, disabled_at, totp_enabled FROM users ORDER BY id'
    )
    .all();
  return json(users);
};
