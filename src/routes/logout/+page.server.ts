import { redirect } from '@sveltejs/kit';
import type { Actions } from './$types';
import { getDb } from '$lib/server/db';
import { destroySession } from '$lib/server/auth';

export const actions: Actions = {
  default: async ({ cookies }) => {
    const token = cookies.get('session');
    if (token) destroySession(getDb(), token);
    cookies.delete('session', { path: '/' });
    redirect(303, '/login');
  }
};
