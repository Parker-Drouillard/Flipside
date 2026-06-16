import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { activeStreamCount } from '$lib/server/stream-tracker';

/**
 * Public liveness/readiness probe for the blue-green deploy.
 *
 * - 200 only once the server is up AND the DB is open + migrated (`getDb()` runs
 *   migrations on first open; a trivial query confirms it's usable). The deploy
 *   waits for this before cutting traffic to a freshly-built instance.
 * - `streams` reports in-flight proxied audio streams on THIS instance; the
 *   deploy drains this to zero before stopping the old instance, so a deploy
 *   never interrupts playback.
 *
 * No auth: it must be reachable by the Docker healthcheck and the deploy script.
 * It exposes only the app version (already shown in-app) and a stream count.
 */
export const GET: RequestHandler = async () => {
  let dbOk = false;
  try {
    getDb().prepare('SELECT 1').get();
    dbOk = true;
  } catch {
    dbOk = false;
  }
  return json(
    { ok: dbOk, version: __APP_VERSION__, streams: activeStreamCount() },
    { status: dbOk ? 200 : 503 }
  );
};
