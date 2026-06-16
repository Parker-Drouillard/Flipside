import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) redirect(303, '/login');

  const db = getDb();
  const row = db
    .prepare('SELECT suggestions_enabled, crossfade_seconds, stream_quality, swipe_enabled, swipe_left_action, swipe_right_action, share_library_auto FROM users WHERE id = ?')
    .get(locals.user.id) as
    | {
        suggestions_enabled: number; crossfade_seconds: number; stream_quality: string;
        swipe_enabled: number; swipe_left_action: string; swipe_right_action: string; share_library_auto: number;
      }
    | undefined;

  return {
    suggestionsEnabled: row ? row.suggestions_enabled !== 0 : true,
    crossfadeSeconds: row ? (row.crossfade_seconds ?? 0) : 0,
    streamQuality: row?.stream_quality ?? 'high',
    swipeEnabled: row ? row.swipe_enabled !== 0 : true,
    swipeLeftAction: row?.swipe_left_action ?? 'none',
    swipeRightAction: row?.swipe_right_action ?? 'none',
    shareLibraryAuto: row ? row.share_library_auto === 1 : false
  };
};
