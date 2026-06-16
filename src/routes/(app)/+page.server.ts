import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { subsonicFor } from '$lib/server/subsonic';
import { getDb } from '$lib/server/db';
import { listStations } from '$lib/server/stations';
import { dedupeAlbums } from '$lib/dedupe';
import { buildMixes } from '$lib/server/mixes';

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) redirect(303, '/login');
  const c = subsonicFor(locals.user!);
  const db = getDb();
  const userId = locals.user!.id;

  const [stations, newest, recent, random, allGenres] = await Promise.all([
    Promise.resolve(listStations(db, userId)),
    c.getAlbumList('newest', 20),
    c.getAlbumList('recent', 20),
    c.getAlbumList('random', 12),
    c.getGenres()
  ]);

  // Top ~12 genres by albumCount
  const genres = allGenres
    .sort((a, b) => b.albumCount - a.albumCount)
    .slice(0, 12);

  // "Made for you" mixes, built from this user's own play history. Best-effort:
  // a failure degrades to an empty section rather than a 500.
  const mixes = await buildMixes(db, c, userId, newest).catch(() => []);

  // Collapse duplicate albums (same album uploaded/shared twice or present in
  // multiple qualities) so the home rows don't show repeats. Rows render
  // whatever remains after dedupe — we intentionally do not pad back to a full
  // count, matching the pool/library views (see $lib/dedupe + pool-browse.ts).
  return {
    stations,
    newest: dedupeAlbums(newest),
    recent: dedupeAlbums(recent),
    random: dedupeAlbums(random),
    genres,
    mixes
  };
};
