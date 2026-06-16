import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) redirect(303, '/login');
  const starred = await subsonicFor(locals.user).getStarred2();
  // Newest stars first (getStarred2 returns starred order).
  return { songs: starred.song ?? [] };
};
