import { json, error } from '@sveltejs/kit';
import { unlinkSync } from 'node:fs';
import { join, normalize } from 'node:path';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { audit } from '$lib/server/invites';
import { queueScan } from '$lib/server/scan-queue';

export const DELETE: RequestHandler = async ({ locals, request }) => {
  const admin = requireAdmin(locals.user);
  const db = getDb();

  const body = await request.json().catch(() => ({}));
  const path = String(body.path ?? '');
  if (!path) error(400, 'path required');

  // Guard: path must be under MUSIC_ROOT/shared
  const sharedRoot = join(process.env.MUSIC_ROOT ?? '/music', 'shared');
  const normalized = normalize(path);
  if (!normalized.startsWith(normalize(sharedRoot) + '/')) {
    error(400, 'path is not within the shared pool');
  }

  try {
    unlinkSync(normalized);
  } catch (e: any) {
    if (e?.code === 'ENOENT') error(404, 'file not found');
    if (e?.code === 'EISDIR' || e?.code === 'EPERM') error(400, 'not a file');
    throw e;
  }

  db.prepare(
    `INSERT INTO file_provenance (file_path, action, acting_username, source_path, size_bytes)
     VALUES (?, 'admin_remove', ?, NULL, 0)`
  ).run(normalized, admin.username);

  // Refund quota to the original contributor (most recent upload/share row with size > 0).
  const origin = db
    .prepare(
      `SELECT acting_username, size_bytes FROM file_provenance
       WHERE file_path = ? AND action IN ('upload', 'share') AND size_bytes > 0
       ORDER BY id DESC LIMIT 1`
    )
    .get(normalized) as { acting_username: string; size_bytes: number } | undefined;

  if (origin) {
    // Refund the original contributor's used_bytes (cannot go below 0).
    db.prepare(
      'UPDATE users SET used_bytes = MAX(0, used_bytes - ?) WHERE username = ?'
    ).run(origin.size_bytes, origin.acting_username);
  }

  audit(db, admin.username, 'shared_file.remove', normalized);
  queueScan();

  return json({ ok: true });
};
