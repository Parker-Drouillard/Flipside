import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';

// Anomaly-only playback telemetry from the client player. The client beacons a
// row when playback misbehaves (stalls, play() rejected, circuit breaker, station
// fetch failure) so issues we can't reproduce surface as data. `stall_recovered`
// is the positive counterpart to `stall` — it confirms a stall self-healed (used
// to measure recovery efficacy). Best-effort and low-volume — the client
// throttles/dedupes before sending.

const ALLOWED_EVENTS = new Set(['stall', 'stall_recovered', 'play_rejected', 'breaker', 'fetch_fail']);
const DETAIL_MAX = 500;

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  // sendBeacon posts a Blob (application/json) — request.json() handles it.
  const body = await request.json().catch(() => ({}));

  const event = typeof body.event === 'string' ? body.event : '';
  if (!ALLOWED_EVENTS.has(event)) error(400, 'unknown event');

  const visibility = typeof body.visibility === 'string' ? body.visibility.slice(0, 20) : null;
  const source = typeof body.source === 'string' ? body.source.slice(0, 60) : null;
  const trackId = typeof body.trackId === 'string' ? body.trackId.slice(0, 100) : null;
  const positionSec =
    typeof body.positionSec === 'number' && Number.isFinite(body.positionSec)
      ? Math.max(0, Math.floor(body.positionSec))
      : null;
  const queueIndex =
    typeof body.queueIndex === 'number' && Number.isFinite(body.queueIndex)
      ? Math.floor(body.queueIndex)
      : null;
  const detail = typeof body.detail === 'string' ? body.detail.slice(0, DETAIL_MAX) : null;
  const userAgent = request.headers.get('user-agent');

  const db = getDb();
  db.prepare(
    `INSERT INTO playback_diagnostics
       (user_id, event, visibility, source, track_id, position_sec, queue_index, detail, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(locals.user.id, event, visibility, source, trackId, positionSec, queueIndex, detail, userAgent);

  return new Response(null, { status: 204 });
};
