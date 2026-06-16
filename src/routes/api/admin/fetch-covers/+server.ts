import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { SubsonicClient } from '$lib/server/subsonic';
import { fetchMissingCovers } from '$lib/server/artwork-fetch';
import { audit } from '$lib/server/invites';

/** Module-level in-flight guard: only one cover-backfill job at a time. */
let running = false;

/**
 * Runs the cover backfill detached from the request, then triggers a Navidrome
 * scan so it picks up the newly-written folder covers, and audits the counts.
 */
async function runFetchCovers(actor: string): Promise<void> {
  const db = getDb();
  try {
    const counts = await fetchMissingCovers(db);
    const detail = `found ${counts.found} notfound ${counts.notfound} failed ${counts.failed}`;
    console.log(`admin.fetch-covers[${actor}]: done — ${detail}`);

    // Nudge Navidrome to scan so the new cover.jpg files are indexed.
    if (counts.found > 0) {
      const { ND_ADMIN_USER, ND_ADMIN_PASS, NAVIDROME_URL } = process.env;
      if (ND_ADMIN_USER && ND_ADMIN_PASS) {
        try {
          await new SubsonicClient(NAVIDROME_URL ?? 'http://localhost:4533', ND_ADMIN_USER, ND_ADMIN_PASS).startScan();
        } catch (e: any) {
          console.error(`admin.fetch-covers[${actor}]: scan trigger failed:`, e?.message ?? e);
        }
      }
    }

    try {
      audit(db, actor, 'admin.fetch-covers', detail);
    } catch { /* best-effort audit */ }
  } finally {
    running = false;
  }
}

export const POST: RequestHandler = async ({ locals }) => {
  const user = requireAdmin(locals.user);
  if (running) return json({ message: 'a cover backfill is already running' }, { status: 409 });

  running = true;
  void runFetchCovers(user.username).catch((e) => {
    console.error(`admin.fetch-covers[${user.username}]: crashed`, e);
    running = false;
  });

  return json({ started: true }, { status: 202 });
};
