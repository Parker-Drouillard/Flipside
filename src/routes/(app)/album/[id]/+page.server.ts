import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const load: PageServerLoad = async ({ locals, params }) => {
  if (!locals.user) redirect(303, '/login');
  return { album: await subsonicFor(locals.user!).getAlbum(params.id) };
};
