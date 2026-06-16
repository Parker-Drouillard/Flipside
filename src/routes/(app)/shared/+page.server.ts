import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { subsonicFor } from '$lib/server/subsonic';
import { listSharedAlbums } from '$lib/server/pool-browse';

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) redirect(303, '/login');
  const view = await listSharedAlbums(getDb(), subsonicFor(locals.user));
  return view; // { albums, cdAlbumIds, genres, uploaders, albumUploaders }
};
