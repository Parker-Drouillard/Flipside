import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { needsSetup, createFirstAdmin } from '$lib/server/setup';
import { ndAdmin } from '$lib/server/nd-admin';
import { createSession, SESSION_DAYS } from '$lib/server/auth';

export const load: PageServerLoad = async () => {
  if (!needsSetup(getDb())) redirect(303, '/');
};

export const actions: Actions = {
  default: async ({ request, cookies }) => {
    const form = await request.formData();
    const username = String(form.get('username') ?? '').trim();
    const password = String(form.get('password') ?? '');
    const confirm = String(form.get('confirm') ?? '');

    if (!username) return fail(400, { message: 'Username is required.' });
    if (password.length < 10) return fail(400, { message: 'Password must be at least 10 characters.' });
    if (password !== confirm) return fail(400, { message: 'Passwords do not match.' });

    // Verify Navidrome connectivity before creating anything.
    try {
      await ndAdmin().listLibraries();
    } catch {
      return fail(502, {
        message:
          'Cannot reach Navidrome with ND_ADMIN_USER/ND_ADMIN_PASS — check the env and that Navidrome is up.'
      });
    }

    const db = getDb();
    let userId: number;
    try {
      userId = await createFirstAdmin(db, {
        username,
        password,
        ndUser: process.env.ND_ADMIN_USER!,
        ndPass: process.env.ND_ADMIN_PASS!
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return fail(400, { message: msg });
    }

    const token = createSession(db, userId, request.headers.get('user-agent'));
    cookies.set('session', token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: (process.env.ORIGIN ?? '').startsWith('https:'),
      maxAge: SESSION_DAYS * 24 * 3600
    });
    redirect(303, '/');
  }
};
