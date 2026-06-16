import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) redirect(303, '/login');

  const db = getDb();
  const row = db
    .prepare('SELECT totp_enabled FROM users WHERE id = ?')
    .get(locals.user.id) as { totp_enabled: number } | undefined;

  return {
    totpEnabled: row ? row.totp_enabled !== 0 : false
  };
};
