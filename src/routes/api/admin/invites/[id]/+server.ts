import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { revokeInvite, audit } from '$lib/server/invites';

export const DELETE: RequestHandler = async ({ locals, params }) => {
  const admin = requireAdmin(locals.user);
  const db = getDb();
  const changed = revokeInvite(db, admin.id, Number(params.id));
  if (changed) audit(db, admin.username, 'invite.revoke', `invite ${params.id}`);
  return json({ ok: changed });
};
