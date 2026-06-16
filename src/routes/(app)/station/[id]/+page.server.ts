import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getStation, stationVotes } from '$lib/server/stations';

export const load: PageServerLoad = async ({ locals, params }) => {
  if (!locals.user) redirect(303, '/login');
  const id = Number(params.id);
  const db = getDb();
  const station = getStation(db, locals.user!.id, id);
  if (!station) redirect(302, '/stations');
  const votes = stationVotes(db, locals.user!.id, id);
  return { station, votes };
};
