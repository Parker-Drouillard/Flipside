import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { deviceLabel } from '$lib/server/device-label';

// Server-mirrored playback state: one row per user, latest write wins (upsert).
// Lets "continue listening" resume on a different device. The client posts this
// throttled (and via sendBeacon on pagehide); we stamp the device (UA) + time.
export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const trackId = typeof body.trackId === 'string' ? body.trackId : null;
  if (!trackId) error(400, 'trackId is required');
  const positionSec =
    typeof body.positionSec === 'number' && Number.isFinite(body.positionSec)
      ? Math.max(0, Math.floor(body.positionSec))
      : 0;
  const context = typeof body.context === 'string' ? body.context : null;
  const queueJson = typeof body.queueJson === 'string' ? body.queueJson : null;
  const device = request.headers.get('user-agent');

  const db = getDb();
  db.prepare(
    `INSERT INTO playback_state (user_id, track_id, position_sec, queue_json, context, device, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       track_id = excluded.track_id,
       position_sec = excluded.position_sec,
       queue_json = excluded.queue_json,
       context = excluded.context,
       device = excluded.device,
       updated_at = excluded.updated_at`
  ).run(locals.user.id, trackId, positionSec, queueJson, context, device);

  return json({ ok: true });
};

export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.user) error(401);
  const db = getDb();
  const row = db
    .prepare(
      `SELECT track_id, position_sec, queue_json, context, device, updated_at
       FROM playback_state WHERE user_id = ?`
    )
    .get(locals.user.id) as
    | {
        track_id: string | null;
        position_sec: number | null;
        queue_json: string | null;
        context: string | null;
        device: string | null;
        updated_at: string;
      }
    | undefined;

  if (!row || !row.track_id) return json(null);

  return json({
    trackId: row.track_id,
    positionSec: row.position_sec ?? 0,
    queueJson: row.queue_json,
    context: row.context,
    device: row.device,
    deviceLabel: deviceLabel(row.device),
    updatedAt: row.updated_at
  });
};
