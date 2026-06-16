import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { audit } from '$lib/server/invites';

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  const admin = requireAdmin(locals.user);
  const db = getDb();
  const id = Number(params.id);
  if (id === admin.id) error(400, 'cannot modify your own account here');
  const body = await request.json().catch(() => ({}));
  if (typeof body.quota_bytes === 'number' && Number.isFinite(body.quota_bytes) && body.quota_bytes >= 0) {
    db.prepare('UPDATE users SET quota_bytes = ? WHERE id = ?').run(Math.floor(body.quota_bytes), id);
    audit(db, admin.username, 'user.quota', `user ${id} → ${body.quota_bytes}`);
  }
  if (typeof body.disabled === 'boolean') {
    db.prepare(`UPDATE users SET disabled_at = ${body.disabled ? "datetime('now')" : 'NULL'} WHERE id = ?`).run(id);
    if (body.disabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    audit(db, admin.username, body.disabled ? 'user.disable' : 'user.enable', `user ${id}`);
  }
  if (body.reset_2fa === true) {
    db.prepare('UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL WHERE id = ?').run(id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    audit(db, admin.username, 'user.2fa-reset', `user ${id}`);
  }
  return json(
    db
      .prepare('SELECT id, username, role, quota_bytes, used_bytes, disabled_at, totp_enabled FROM users WHERE id = ?')
      .get(id)
  );
};
