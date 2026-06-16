import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { runBackfill } from '$lib/server/cd-backfill';
import { adminSubsonic } from '$lib/server/pool-membership';

/**
 * Admin-only CD ingest repair: restore set-aside sidecars (.bad/.done), re-sweep
 * them, and rebuild pool membership. `?dryRun=1` reports without changing state.
 * Response: { restored, processed, inserted, skipped, failed, dryRun }.
 */
export const POST: RequestHandler = async ({ locals, url }) => {
  requireAdmin(locals.user);
  const dryRun = url.searchParams.get('dryRun') === '1';
  const result = await runBackfill(getDb(), adminSubsonic(), { dryRun });
  return json(result);
};
