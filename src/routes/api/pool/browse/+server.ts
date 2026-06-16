import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { listSharedContributions } from '$lib/server/shared-pool';

export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.user) error(401);

  const db = getDb();
  const contributions = listSharedContributions(db);
  const uploaders = [...new Set(contributions.map((c) => c.acting_username))].sort();

  return json({ contributions, uploaders });
};
