import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) redirect(303, '/login');
  const albums = await subsonicFor(locals.user!).getAlbumList('alphabeticalByName', 60, 0);
  return { albums };
};
