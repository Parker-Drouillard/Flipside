import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { subsonicFor } from '$lib/server/subsonic';
import { listLibraryAlbums } from '$lib/server/pool-browse';
import { dedupeAlbums } from '$lib/dedupe';

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) redirect(303, '/login');
  // Collapse duplicate albums so the client receives a clean grid.
  const albums = dedupeAlbums(await listLibraryAlbums(getDb(), subsonicFor(locals.user)));
  return { albums };
};
