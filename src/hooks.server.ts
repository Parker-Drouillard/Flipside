import type { Handle } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { validateSessionDetailed } from '$lib/server/auth';
import { startBackupScheduler } from '$lib/server/backup';
import { startUploadCleanup } from '$lib/server/tus';
import { startIngestSweep } from '$lib/server/ingest';
import { needsSetup } from '$lib/server/setup';

// ORIGIN drives both CSRF form-action checks and the session cookie's Secure flag,
// so a production boot without it would otherwise fail open (insecure cookies).
if (process.env.NODE_ENV === 'production' && !process.env.ORIGIN) {
  throw new Error('ORIGIN must be set in production (e.g. https://music.example.com)');
}
if (
  process.env.NODE_ENV === 'production' &&
  process.env.ORIGIN &&
  !process.env.ORIGIN.startsWith('https:') &&
  process.env.ALLOW_HTTP_ORIGIN !== 'true'
) {
  throw new Error(
    'ORIGIN is not https — session cookies would not be Secure on the public internet. ' +
    'Set ALLOW_HTTP_ORIGIN=true only for private/VPN deployments, or switch ORIGIN to https:// ' +
    '(see docs/DEPLOY.md §7).'
  );
}

// SvelteKit only executes hooks.server.ts at server runtime, not during `npm run build`.
// The guard below is belt-and-suspenders for any non-standard build tooling.
if (process.env.NODE_ENV !== 'test' && !process.env.BUILDING) {
  startBackupScheduler(getDb());
  startUploadCleanup();
  startIngestSweep();
}

// Module-level cache: once setup is complete, skip the COUNT query on every request.
let setupDone = false;

// Paths that must always be accessible regardless of setup state.
const SETUP_BYPASS = ['/setup', '/_app', '/favicon', '/icons', '/manifest', '/service-worker'];

function isBypassPath(pathname: string): boolean {
  return SETUP_BYPASS.some((p) => pathname === p || pathname.startsWith(p + '/') || pathname.startsWith(p + '.'));
}

export const handle: Handle = async ({ event, resolve }) => {
  const token = event.cookies.get('session');
  const validation = token ? validateSessionDetailed(getDb(), token) : null;
  event.locals.user = validation?.user ?? null;
  // Rolling renewal: if the session crossed its midpoint, validate slid the DB
  // expiry forward — re-set the cookie with a matching maxAge so the browser
  // keeps the (now longer-lived) token.
  if (validation?.renewal && token) {
    event.cookies.set('session', token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: (process.env.ORIGIN ?? '').startsWith('https:'),
      maxAge: validation.renewal.maxAge
    });
  }

  // First-run setup redirect guard: runs before any response is generated.
  if (!setupDone) {
    if (needsSetup(getDb())) {
      if (!isBypassPath(event.url.pathname)) {
        redirect(303, '/setup');
      }
    } else {
      setupDone = true;
    }
  }

  const response = await resolve(event);

  // Security headers on all responses. The Content-Security-Policy is NOT set here —
  // it is configured via kit.csp in svelte.config.js so SvelteKit can add hashes for
  // its inline hydration bootstrap (a plain header would block it and kill all JS).
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'same-origin');
  response.headers.set('X-Frame-Options', 'DENY');
  return response;
};
