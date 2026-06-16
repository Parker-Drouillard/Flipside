import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { checkInvite } from '$lib/server/invites';
import { provisionUser } from '$lib/server/provision';
import { ndAdmin } from '$lib/server/nd-admin';
import { createSession, SESSION_DAYS } from '$lib/server/auth';
import { loginLimiter } from '$lib/server/rate-limit';

export const load: PageServerLoad = async ({ locals, url }) => {
  if (locals.user) redirect(303, '/');
  const token = url.searchParams.get('token') ?? '';
  return { inviteOk: token ? checkInvite(getDb(), token) : false };
};

export const actions: Actions = {
  default: async ({ request, cookies, getClientAddress }) => {
    const form = await request.formData();
    const token = String(form.get('token') ?? '');
    const username = String(form.get('username') ?? '').trim().toLowerCase();
    const password = String(form.get('password') ?? '');

    const key = `signup|${getClientAddress()}`;
    if (!loginLimiter.allowed(key)) return fail(429, { message: 'Too many attempts. Try again later.' });

    const db = getDb();
    try {
      const { userId } = await provisionUser(db, ndAdmin(), {
        inviteToken: token,
        username,
        password,
        musicRoot: process.env.MUSIC_ROOT ?? '/music',
        ndMusicRoot: process.env.ND_MUSIC_ROOT ?? process.env.MUSIC_ROOT ?? '/music'
      });
      const session = createSession(db, userId, request.headers.get('user-agent'));
      cookies.set('session', session, {
        path: '/', httpOnly: true, sameSite: 'lax',
        secure: (process.env.ORIGIN ?? '').startsWith('https:'),
        maxAge: SESSION_DAYS * 24 * 3600
      });
    } catch (e: any) {
      loginLimiter.recordFailure(key);
      return fail(400, { message: e?.message ?? 'signup failed' });
    }
    redirect(303, '/');
  }
};
