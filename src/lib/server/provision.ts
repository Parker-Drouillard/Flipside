import { mkdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Db } from './db';
import { createUser } from './auth';
import { encryptSecret, secretKey } from './crypto';
import { checkInvite, consumeInvite, audit } from './invites';

/** Minimal user shape accepted by ensurePersonalLibrary — subset of SessionUser. */
export interface PersonalLibraryUser {
  id: number;
  username: string;
  role: 'admin' | 'member';
}

/**
 * Lazily creates the personal library folder and Navidrome library record for an
 * admin user whose account was created via the setup wizard (which skips the normal
 * member provisioning path).
 *
 * Invariant: member accounts ALWAYS receive library_path during provisionUser.
 * Only wizard-created admins can arrive at share/claim/upload without one.
 * ND admins see all libraries, so no setUserLibraries call is needed.
 *
 * Idempotent: if library_path is already set, returns it immediately.
 * Non-admins: throws immediately — callers should never reach this for members.
 */
export async function ensurePersonalLibrary(
  db: Db,
  nd: NdAdminLike,
  user: PersonalLibraryUser
): Promise<string> {
  // Only wizard-created admins can be missing a personal library.
  if (user.role !== 'admin') throw new Error('ensurePersonalLibrary is only valid for admin accounts');

  const row = db.prepare('SELECT library_path FROM users WHERE id = ?').get(user.id) as { library_path: string | null } | undefined;
  if (row?.library_path) return row.library_path;

  const musicRoot = process.env.MUSIC_ROOT ?? '/music';
  const ndMusicRoot = process.env.ND_MUSIC_ROOT ?? musicRoot;
  const userDir = join(musicRoot, 'users', user.username);
  mkdirSync(userDir, { recursive: true });

  await ensureLibrary(nd, user.username, `${ndMusicRoot}/users/${user.username}`);

  db.prepare('UPDATE users SET library_path = ? WHERE id = ?').run(userDir, user.id);
  audit(db, user.username, 'user.personal-library', `path=${userDir}`);
  return userDir;
}

/** Subset of NdAdminClient that provisioning needs — injected for tests. */
export interface NdAdminLike {
  createUser(userName: string, password: string): Promise<{ id: string }>;
  deleteUser(id: string): Promise<void>;
  listLibraries(): Promise<Array<{ id: number; name: string; path: string }>>;
  createLibrary(name: string, path: string): Promise<{ id: number }>;
  setUserLibraries(ndUserId: string, libraryIds: number[]): Promise<void>;
}

export interface ProvisionInput {
  inviteToken: string;
  username: string;
  password: string;
  musicRoot: string;   // music tree as the companion sees it
  ndMusicRoot: string; // the same tree as Navidrome sees it
}

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,29}$/;
export const validUsername = (u: string) => USERNAME_RE.test(u);

const SHARED_NAME = 'Shared';

/**
 * Find-or-create a Navidrome library and return its id AS REPORTED BY THE LIST
 * ENDPOINT. Never trust the create response's id: some Navidrome versions return
 * it as a JSON string, which then fails the []int decode on user-library
 * assignment ("Invalid request body"). Going list-first also makes provisioning
 * retry-idempotent when a previous failed signup left the library behind
 * (create would 400 with path:"ra.validation.unique").
 */
async function ensureLibrary(nd: NdAdminLike, name: string, path: string): Promise<number> {
  const find = (libs: Array<{ id: number; name: string; path: string }>) =>
    libs.find((l) => l.path === path || l.name === name);
  let lib = find(await nd.listLibraries());
  if (!lib) {
    try {
      await nd.createLibrary(name, path);
    } catch (e: any) {
      if (!String(e?.message ?? '').includes('unique')) throw e; // duplicate → fall through to re-list
    }
    lib = find(await nd.listLibraries());
  }
  if (!lib) throw new Error(`could not create or find Navidrome library at ${path}`);
  return Number(lib.id);
}

export async function provisionUser(db: Db, nd: NdAdminLike, input: ProvisionInput): Promise<{ userId: number }> {
  const username = input.username.trim();
  if (!validUsername(username)) throw new Error('username must be 3-30 chars: lowercase letters, digits, - or _');
  const RESERVED = new Set(['shared', 'users', 'admin', 'navidrome']);
  if (RESERVED.has(username)) throw new Error('that username is reserved');
  if (input.password.length < 10) throw new Error('password must be at least 10 characters');
  if (!checkInvite(db, input.inviteToken)) throw new Error('invite is invalid or expired');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new Error('username is taken');

  // 1. Folder (companion-side path); harmless to leave behind on later failure, but try to clean.
  const userDir = join(input.musicRoot, 'users', username);
  mkdirSync(userDir, { recursive: true });
  mkdirSync(join(input.musicRoot, 'shared'), { recursive: true });

  // 2-4. Navidrome side, with rollback.
  const machinePw = randomBytes(24).toString('hex');
  let ndUserId: string | null = null;
  try {
    ndUserId = (await nd.createUser(username, machinePw)).id;

    const ndShared = `${input.ndMusicRoot}/shared`;
    const sharedLibId = await ensureLibrary(nd, SHARED_NAME, ndShared);
    const userLibId = await ensureLibrary(nd, username, `${input.ndMusicRoot}/users/${username}`);
    await nd.setUserLibraries(ndUserId, [userLibId, sharedLibId]);

    // 5. Companion side — one transaction: user row + invite consumption + audit.
    const userId = await createUser(db, {
      username,
      password: input.password,
      role: 'member',
      navUser: username,
      navPasswordEnc: encryptSecret(machinePw, secretKey())
    });
    try {
      db.transaction(() => {
        db.prepare('UPDATE users SET library_path = ? WHERE id = ?').run(userDir, userId);
        consumeInvite(db, input.inviteToken, username);
        audit(db, username, 'user.provision', `nd_user=${ndUserId}`);
      })();
    } catch (e) {
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      throw e;
    }
    return { userId };
  } catch (e) {
    if (ndUserId) await nd.deleteUser(ndUserId).catch(() => {});
    try { rmdirSync(userDir); } catch { /* non-empty or already gone — leave it */ }
    throw e;
  }
}
