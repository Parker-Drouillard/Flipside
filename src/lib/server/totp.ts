import { generateSecret as _generateSecret, generateSync, verifySync, generateURI } from 'otplib';
import { randomBytes } from 'node:crypto';

/** The TOTP issuer shown in authenticator apps (matches manifest short_name). */
export const TOTP_ISSUER = 'Music';

// ---------------------------------------------------------------------------
// Pre-auth grants — issued after password success for users with TOTP enabled.
// Stored in module scope (process-level singleton, valid for the server lifetime).
// ---------------------------------------------------------------------------

export interface Grant {
  userId: number;
  expires: number;
}

/**
 * Module-level map: random-token → Grant.
 * Exported for testing; pruned on every access via `pruneGrants`.
 */
export const preAuthGrants = new Map<string, Grant>();

const GRANT_TTL_MS = 5 * 60_000; // 5 minutes

/** Remove all expired grants from the map. */
export function pruneGrants(): void {
  const now = Date.now();
  for (const [token, grant] of preAuthGrants) {
    if (grant.expires <= now) preAuthGrants.delete(token);
  }
}

/** Store a new pre-auth grant and return its token. */
export function createGrant(userId: number): string {
  pruneGrants();
  const token = randomBytes(32).toString('hex');
  preAuthGrants.set(token, { userId, expires: Date.now() + GRANT_TTL_MS });
  return token;
}

/** Consume a grant: deletes it and returns userId, or null if expired/missing. */
export function consumeGrant(token: string): number | null {
  pruneGrants();
  const grant = preAuthGrants.get(token);
  if (!grant || grant.expires <= Date.now()) return null;
  preAuthGrants.delete(token);
  return grant.userId;
}

/** Tolerance: ±1 time-step (30 s each side of the current window). */
const WINDOW = 1;

/** Generate a new random Base32 TOTP secret. */
export function generateSecret(): string {
  return _generateSecret();
}

/**
 * Return an otpauth:// URI for QR code generation.
 * @param username - the account label shown in the authenticator app
 * @param secret   - the Base32 secret (unencrypted)
 */
export function otpauthUri(username: string, secret: string): string {
  return generateURI({
    issuer: TOTP_ISSUER,
    label: username,
    secret,
    strategy: 'totp'
  });
}

/**
 * Verify a 6-digit TOTP code against the secret.
 * Returns true only when the code is valid within the configured window.
 */
export function verifyCode(secret: string, code: string): boolean {
  try {
    const token = code.replace(/\s/g, '');
    const result = verifySync({ secret, token, epochTolerance: WINDOW });
    // verifySync returns an object { valid, ... } in otplib v13
    if (result && typeof result === 'object' && 'valid' in result) {
      return (result as { valid: boolean }).valid;
    }
    return Boolean(result);
  } catch {
    return false;
  }
}

/**
 * Generate the current valid TOTP code for a given secret.
 * Used in tests only.
 */
export function generateCode(secret: string): string {
  return generateSync({ secret });
}
