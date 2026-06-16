import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { getAdminStats } from '$lib/server/admin-stats';

export const GET: RequestHandler = async ({ locals }) => {
  requireAdmin(locals.user);
  const db = getDb();
  return json(getAdminStats(db));
};
