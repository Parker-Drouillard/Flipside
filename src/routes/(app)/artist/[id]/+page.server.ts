import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const load: PageServerLoad = async ({ locals, params }) => {
  if (!locals.user) redirect(303, '/login');
  return { artist: await subsonicFor(locals.user!).getArtist(params.id) };
};
