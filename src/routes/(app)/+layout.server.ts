import { redirect } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';
import { getDb } from '$lib/server/db';

export const load: LayoutServerLoad = async ({ locals }) => {
  if (!locals.user) redirect(303, '/login');
  const db = getDb();
  const row = db
    .prepare('SELECT suggestions_enabled, crossfade_seconds, stream_quality, swipe_enabled, swipe_left_action, swipe_right_action FROM users WHERE id = ?')
    .get(locals.user.id) as
    | {
        suggestions_enabled: number; crossfade_seconds: number; stream_quality: string;
        swipe_enabled: number; swipe_left_action: string; swipe_right_action: string;
      }
    | undefined;
  const suggestionsEnabled = row ? row.suggestions_enabled !== 0 : true;
  const crossfadeSeconds = row ? (row.crossfade_seconds ?? 0) : 0;
  const streamQuality = row?.stream_quality ?? 'high';
  const feedbackEnabled = (process.env.FEEDBACK_ENABLED ?? '').toLowerCase() === 'true';
  return {
    username: locals.user.username, role: locals.user.role,
    suggestionsEnabled, crossfadeSeconds, streamQuality, feedbackEnabled,
    swipeEnabled: row ? row.swipe_enabled !== 0 : true,
    swipeLeftAction: row?.swipe_left_action ?? 'none',
    swipeRightAction: row?.swipe_right_action ?? 'none'
  };
};
