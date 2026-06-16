import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getUserByUsername, verifyPassword, hashPassword, createSession, SESSION_DAYS } from '$lib/server/auth';
import { loginLimiter, loginIpLimiter } from '$lib/server/rate-limit';
import { decryptSecret, secretKey } from '$lib/server/crypto';
import { verifyCode, createGrant, consumeGrant } from '$lib/server/totp';

// Timing-pad hash: generated once at boot so missing-user and wrong-password paths
// spend comparable time in argon2, defeating username-enumeration via response timing.
let _timingPadHash: string | null = null;
async function getTimingPadHash(): Promise<string> {
  if (!_timingPadHash) {
    _timingPadHash = await hashPassword('timing-pad');
  }
  return _timingPadHash;
}

export const load: PageServerLoad = async ({ locals }) => {
  if (locals.user) redirect(303, '/');
};

export const actions: Actions = {
  /** Step 1: username + password (the primary login form). */
  login: async ({ request, cookies, getClientAddress }) => {
    const form = await request.formData();
    const username = String(form.get('username') ?? '').trim();
    const password = String(form.get('password') ?? '');
    // "Remember me on this device" → 30-day session; unchecked → 1-day session.
    const remember = form.get('remember') != null;
    const lifetimeDays = remember ? SESSION_DAYS : 1;
    const ip = getClientAddress();
    const key = `${ip}|${username}`;

    if (!loginIpLimiter.allowed(ip)) {
      return fail(429, { message: 'Too many attempts. Try again in 15 minutes.' });
    }
    if (!loginLimiter.allowed(key)) {
      return fail(429, { message: 'Too many attempts. Try again in 15 minutes.' });
    }

    const db = getDb();
    const user = username ? getUserByUsername(db, username) : undefined;
    // Always run an argon2 verify to equalise timing for missing vs wrong-password,
    // preventing username enumeration via response-time differences.
    const hashToVerify = user ? user.password_hash : await getTimingPadHash();
    const passwordOk = await verifyPassword(hashToVerify, password);
    const ok = user && passwordOk;
    if (!ok) {
      loginLimiter.recordFailure(key);
      loginIpLimiter.recordFailure(ip);
      return fail(400, { message: 'Invalid username or password.' });
    }

    // Check whether this user has TOTP enabled
    const totpRow = db
      .prepare('SELECT totp_enabled, totp_secret_enc FROM users WHERE id = ?')
      .get(user.id) as { totp_enabled: number; totp_secret_enc: string | null } | undefined;

    if (totpRow?.totp_enabled) {
      // Do NOT create a session - issue a short-lived pre-auth grant instead
      loginLimiter.recordSuccess(key);
      loginIpLimiter.recordSuccess(ip);
      const token = createGrant(user.id);
      // Carry the "remember me" choice into step 2 (the totp form re-submits it).
      return fail(400, { totpPending: true, preauth: token, remember });
    }

    // No 2FA - normal session creation
    loginLimiter.recordSuccess(key);
    loginIpLimiter.recordSuccess(ip);
    // Secure cookies only work when the site is actually served over HTTPS.
    // Phase 1 runs HTTP behind the VPN; Phase 4 turns on TLS and this flips automatically.
    const sessionToken = createSession(db, user.id, request.headers.get('user-agent'), lifetimeDays);
    cookies.set('session', sessionToken, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: (process.env.ORIGIN ?? '').startsWith('https:'),
      maxAge: lifetimeDays * 24 * 3600
    });
    redirect(303, '/');
  },

  /** Step 2: TOTP code verification */
  totp: async ({ request, cookies, getClientAddress }) => {
    const form = await request.formData();
    const preauth = String(form.get('preauth') ?? '');
    const code = String(form.get('code') ?? '');
    const remember = form.get('remember') != null;
    const lifetimeDays = remember ? SESSION_DAYS : 1;
    const ip = getClientAddress();
    const rateLimitKey = `totp|${ip}`;

    if (!loginLimiter.allowed(rateLimitKey)) {
      return fail(429, { totpPending: true, preauth, remember, message: 'Too many attempts. Try again in 15 minutes.' });
    }

    const userId = consumeGrant(preauth);
    if (userId === null) {
      loginLimiter.recordFailure(rateLimitKey);
      return fail(400, { message: 'Session expired. Please sign in again.' });
    }

    const db = getDb();
    const row = db
      .prepare('SELECT totp_secret_enc FROM users WHERE id = ?')
      .get(userId) as { totp_secret_enc: string | null } | undefined;

    if (!row?.totp_secret_enc) {
      return fail(400, { message: 'Authentication error. Please sign in again.' });
    }

    const key = secretKey();
    const secret = decryptSecret(row.totp_secret_enc, key);

    if (!verifyCode(secret, code)) {
      loginLimiter.recordFailure(rateLimitKey);
      // Re-issue a fresh grant so the user can try again without re-entering password
      const freshToken = createGrant(userId);
      return fail(400, { totpPending: true, preauth: freshToken, remember, message: 'Invalid code. Please try again.' });
    }

    // Code is valid - create session
    loginLimiter.recordSuccess(rateLimitKey);

    const sessionToken = createSession(db, userId, request.headers.get('user-agent'), lifetimeDays);
    cookies.set('session', sessionToken, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: (process.env.ORIGIN ?? '').startsWith('https:'),
      maxAge: lifetimeDays * 24 * 3600
    });
    redirect(303, '/');
  }
};
