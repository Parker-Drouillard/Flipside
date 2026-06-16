import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { subsonicFor } from '$lib/server/subsonic';
import { getDb } from '$lib/server/db';
import { listStations } from '$lib/server/stations';

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) redirect(303, '/login');
  const c = subsonicFor(locals.user!);
  const db = getDb();

  // Promise.allSettled: one failure must not blank the whole page
  const [stationsResult, playlistsResult] = await Promise.allSettled([
    Promise.resolve(listStations(db, locals.user!.id)),
    c.getPlaylists()
  ]);

  const stations = stationsResult.status === 'fulfilled' ? stationsResult.value : [];
  const recentPlaylists = playlistsResult.status === 'fulfilled'
    ? playlistsResult.value.slice(0, 6)
    : [];

  return { stations, recentPlaylists };
};
