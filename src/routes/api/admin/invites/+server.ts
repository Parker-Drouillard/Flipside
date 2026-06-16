import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { mintInvite, listInvites, audit } from '$lib/server/invites';

export const GET: RequestHandler = async ({ locals }) => {
  const admin = requireAdmin(locals.user);
  const db = getDb();
  return json(listInvites(db).map(({ token_hash, ...rest }) => rest)); // never expose hashes
};

export const POST: RequestHandler = async ({ locals, url }) => {
  const admin = requireAdmin(locals.user);
  const db = getDb();
  const token = mintInvite(db, admin.id);
  audit(db, admin.username, 'invite.mint');
  return json({ token, link: `${url.origin}/signup?token=${token}` }, { status: 201 });
};
