import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { requireAdmin } from '$lib/server/admin-guard';
import { listInvites, listAudit } from '$lib/server/invites';
import { listFeedback } from '$lib/server/feedback';
import { getAdminStats } from '$lib/server/admin-stats';

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) redirect(303, '/login');
  requireAdmin(locals.user);
  const db = getDb();

  const users = db
    .prepare(
      'SELECT id, username, role, quota_bytes, used_bytes, created_at, disabled_at, totp_enabled FROM users ORDER BY id'
    )
    .all() as Array<{
    id: number;
    username: string;
    role: string;
    quota_bytes: number;
    used_bytes: number;
    created_at: string;
    disabled_at: string | null;
    totp_enabled: number;
  }>;

  const invites = listInvites(db).map(({ token_hash, ...rest }) => rest);

  const auditTail = listAudit(db, 20);

  const feedbackEnabled = (process.env.FEEDBACK_ENABLED ?? '').toLowerCase() === 'true';
  const feedbackItems = feedbackEnabled ? listFeedback(db, 50) : [];

  const stats = getAdminStats(db);

  return { users, invites, auditTail, feedbackEnabled, feedbackItems, stats };
};
