import { error } from '@sveltejs/kit';
import type { SessionUser } from './auth';

export function requireAdmin(user: SessionUser | null): SessionUser {
  if (!user) error(401);
  if (user.role !== 'admin') error(403, 'admin only');
  return user;
}
