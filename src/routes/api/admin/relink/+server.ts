import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { SubsonicClient } from '$lib/server/subsonic';

export const POST: RequestHandler = async ({ locals }) => {
  requireAdmin(locals.user);
  const db = getDb();

  const ndUrl = process.env.NAVIDROME_URL ?? 'http://localhost:4533';
  const adminUser = process.env.ND_ADMIN_USER;
  const adminPass = process.env.ND_ADMIN_PASS;
  if (!adminUser || !adminPass) {
    error(503, 'ND_ADMIN_USER/ND_ADMIN_PASS not configured');
  }
  const client = new SubsonicClient(ndUrl, adminUser, adminPass);

  // Fetch all distinct track_ids with their latest artist/title snapshot.
  const rows = db
    .prepare(
      `SELECT track_id,
              MAX(artist) AS artist,
              MAX(title)  AS title
       FROM station_feedback
       GROUP BY track_id`
    )
    .all() as Array<{ track_id: string; artist: string | null; title: string | null }>;

  let checked = 0;
  let relinked = 0;
  let orphaned = 0;

  for (const row of rows) {
    checked++;
    try {
      // Try getSong — succeeds if track_id is still valid.
      await client.getSong(row.track_id);
      // Track still valid — no relink needed.
    } catch {
      // Track gone — try search3 to find replacement.
      const query = [row.artist, row.title].filter(Boolean).join(' ');
      if (!query) { orphaned++; continue; }

      let newId: string | null = null;
      try {
        const results = await client.search(query);
        const hit = (results.song ?? []).find(
          (s) =>
            (s.artist ?? '').toLowerCase() === (row.artist ?? '').toLowerCase() &&
            (s.title ?? '').toLowerCase() === (row.title ?? '').toLowerCase()
        );
        if (hit) newId = hit.id;
      } catch { /* search failure → orphan */ }

      if (newId && newId !== row.track_id) {
        db.prepare('UPDATE station_feedback SET track_id = ? WHERE track_id = ?').run(newId, row.track_id);
        relinked++;
      } else {
        orphaned++;
      }
    }
  }

  return json({ checked, relinked, orphaned });
};
