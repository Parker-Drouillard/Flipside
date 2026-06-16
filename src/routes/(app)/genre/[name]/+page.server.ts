import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const load: PageServerLoad = async ({ locals, params }) => {
  if (!locals.user) redirect(303, '/login');
  const genre = params.name; // params are already decoded by SvelteKit (Issue 8)
  const albums = await subsonicFor(locals.user!).getAlbumsByGenre(genre, 40, 0);
  return { genre, albums };
};
