import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { startLibraryShare } from '$lib/server/share-library-job';

export const PATCH: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);

  const body = await request.json().catch(() => ({}));
  const db = getDb();

  const updates: string[] = [];
  const values: unknown[] = [];

  // Detect a 0 → 1 transition of share_library_auto so we can kick off the
  // one-time bulk share AFTER persisting the new value (below).
  let kickOffBulkShare = false;
  if ('share_library_auto' in body) {
    const next = body.share_library_auto ? 1 : 0;
    const cur = db.prepare('SELECT share_library_auto FROM users WHERE id = ?').get(locals.user.id) as { share_library_auto: number } | undefined;
    if (next === 1 && (cur?.share_library_auto ?? 0) === 0) kickOffBulkShare = true;
    updates.push('share_library_auto = ?');
    values.push(next);
  }

  if ('suggestions_enabled' in body) {
    updates.push('suggestions_enabled = ?');
    values.push(body.suggestions_enabled ? 1 : 0);
  }

  if ('crossfade_seconds' in body) {
    const n = body.crossfade_seconds;
    if (!Number.isInteger(n) || n < 0 || n > 12) error(400, 'crossfade_seconds must be an integer between 0 and 12');
    updates.push('crossfade_seconds = ?');
    values.push(n);
  }

  if ('stream_quality' in body) {
    if (!['lossless', 'high', 'saver'].includes(body.stream_quality))
      error(400, 'stream_quality must be lossless, high, or saver');
    updates.push('stream_quality = ?');
    values.push(body.stream_quality);
  }

  if ('swipe_enabled' in body) {
    updates.push('swipe_enabled = ?');
    values.push(body.swipe_enabled ? 1 : 0);
  }

  if ('swipe_left_action' in body) {
    if (!['none', 'add_library', 'favorite', 'queue'].includes(body.swipe_left_action))
      error(400, 'swipe_left_action must be none, add_library, favorite, or queue');
    updates.push('swipe_left_action = ?');
    values.push(body.swipe_left_action);
  }

  if ('swipe_right_action' in body) {
    if (!['none', 'add_library', 'favorite', 'queue'].includes(body.swipe_right_action))
      error(400, 'swipe_right_action must be none, add_library, favorite, or queue');
    updates.push('swipe_right_action = ?');
    values.push(body.swipe_right_action);
  }

  if (updates.length === 0) error(400, 'no updatable fields provided');

  values.push(locals.user.id);
  db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...values);

  // Auto-share just turned on: detached one-time bulk share (reuses the same
  // mechanism as POST /api/pool/share-library). Never blocks the PATCH response.
  if (kickOffBulkShare) {
    const u = locals.user;
    void startLibraryShare(u).catch((e) => {
      console.error(`account.share_library_auto[${u.username}]: bulk share failed to start`, e);
    });
  }

  const row = db
    .prepare('SELECT suggestions_enabled, crossfade_seconds, stream_quality, swipe_enabled, swipe_left_action, swipe_right_action, share_library_auto FROM users WHERE id = ?')
    .get(locals.user.id) as {
      suggestions_enabled: number; crossfade_seconds: number; stream_quality: string;
      swipe_enabled: number; swipe_left_action: string; swipe_right_action: string; share_library_auto: number;
    };

  return json({
    suggestions_enabled: row.suggestions_enabled === 1,
    crossfade_seconds: row.crossfade_seconds,
    stream_quality: row.stream_quality,
    swipe_enabled: row.swipe_enabled === 1,
    swipe_left_action: row.swipe_left_action,
    swipe_right_action: row.swipe_right_action,
    share_library_auto: row.share_library_auto === 1
  });
};
