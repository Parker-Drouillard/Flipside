import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { generateSecret, otpauthUri, verifyCode } from '$lib/server/totp';
import { encryptSecret, decryptSecret, secretKey } from '$lib/server/crypto';
import { audit } from '$lib/server/invites';
import qrcode from 'qrcode';

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);

  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const action = body.action;

  const db = getDb();
  const user = locals.user;
  const username = user.username;

  if (action === 'setup') {
    // Re-enrolment guard: while 2FA is active, a hijacked session must not be able
    // to silently rotate the secret. 'disable' (which requires a current code) first.
    const row = db.prepare('SELECT totp_enabled FROM users WHERE id = ?').get(user.id) as { totp_enabled: number };
    if (row?.totp_enabled) {
      return json({ ok: false, message: 'Two-factor is already enabled — disable it first (requires a current code).' }, { status: 400 });
    }
    // Generate a new secret, encrypt it, store it (totp_enabled stays 0)
    const secret = generateSecret();
    const key = secretKey();
    const enc = encryptSecret(secret, key);
    db.prepare('UPDATE users SET totp_secret_enc = ? WHERE id = ?').run(enc, user.id);

    const uri = otpauthUri(username, secret);
    const qrDataUrl = await qrcode.toDataURL(uri);

    return json({ uri, secret, qrDataUrl });
  }

  if (action === 'enable') {
    const code = String(body.code ?? '');
    // Load the stored (not-yet-enabled) secret
    const row = db
      .prepare('SELECT totp_secret_enc, totp_enabled FROM users WHERE id = ?')
      .get(user.id) as { totp_secret_enc: string | null; totp_enabled: number } | undefined;
    if (!row?.totp_secret_enc) error(400, 'no pending setup — call setup first');
    if (row.totp_enabled) error(400, '2FA is already enabled');

    const key = secretKey();
    const secret = decryptSecret(row.totp_secret_enc, key);
    if (!verifyCode(secret, code)) {
      return json({ ok: false, message: 'Invalid code. Please try again.' }, { status: 400 });
    }

    db.prepare('UPDATE users SET totp_enabled = 1 WHERE id = ?').run(user.id);
    audit(db, username, '2fa.enable');

    return json({ ok: true });
  }

  if (action === 'disable') {
    const code = String(body.code ?? '');
    const row = db
      .prepare('SELECT totp_secret_enc, totp_enabled FROM users WHERE id = ?')
      .get(user.id) as { totp_secret_enc: string | null; totp_enabled: number } | undefined;
    if (!row?.totp_enabled) error(400, '2FA is not enabled');
    if (!row.totp_secret_enc) error(400, 'no secret stored');

    const key = secretKey();
    const secret = decryptSecret(row.totp_secret_enc, key);
    if (!verifyCode(secret, code)) {
      return json({ ok: false, message: 'Invalid code. Please try again.' }, { status: 400 });
    }

    db.prepare('UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL WHERE id = ?').run(user.id);
    audit(db, username, '2fa.disable');

    return json({ ok: true });
  }

  error(400, 'unknown action');
};
