import { json } from '@sveltejs/kit';
import { join } from 'node:path';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';

export const GET: RequestHandler = async ({ locals, url }) => {
  requireAdmin(locals.user);
  const db = getDb();
  const q = url.searchParams.get('q') ?? '';
  const rows = (q
    ? db
        .prepare(
          `SELECT id, file_path, mbid, artist, title, album, action, acting_username, source_path, size_bytes, created_at
           FROM file_provenance
           WHERE file_path LIKE ? OR artist LIKE ? OR title LIKE ?
           ORDER BY id DESC
           LIMIT 200`
        )
        .all(`%${q}%`, `%${q}%`, `%${q}%`)
    : db
        .prepare(
          `SELECT id, file_path, mbid, artist, title, album, action, acting_username, source_path, size_bytes, created_at
           FROM file_provenance
           ORDER BY id DESC
           LIMIT 200`
        )
        .all()) as any[];

  const sharedPrefix = join(process.env.MUSIC_ROOT ?? '/music', 'shared') + '/';
  const annotated = rows.map((row) => ({
    ...row,
    shared: row.file_path.startsWith(sharedPrefix)
  }));
  return json(annotated);
};
