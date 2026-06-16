import type { Db } from './db';
import { createUser } from './auth';
import { encryptSecret, secretKey } from './crypto';
import { validUsername } from './provision';

export function needsSetup(db: Db): boolean {
  return (db.prepare('SELECT COUNT(*) c FROM users').get() as { c: number }).c === 0;
}

/** Creates the first admin, paired with the Navidrome admin account (env creds). */
export async function createFirstAdmin(
  db: Db,
  input: { username: string; password: string; ndUser: string; ndPass: string }
): Promise<number> {
  if (!needsSetup(db)) throw new Error('setup already completed');
  const username = input.username.trim().toLowerCase();
  if (!validUsername(username)) throw new Error('username must be 3-30 chars: lowercase letters, digits, - or _');
  if (input.password.length < 10) throw new Error('password must be at least 10 characters');
  return createUser(db, {
    username,
    password: input.password,
    role: 'admin',
    navUser: input.ndUser,
    navPasswordEnc: encryptSecret(input.ndPass, secretKey())
  });
}
