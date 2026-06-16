/**
 * Playwright globalSetup: wipe and seed ./data/e2e.db before the server starts.
 * Runs in the same process as Playwright (not the app server), so we use the
 * scripts/create-admin.js logic directly via a child process with the right env.
 */
import { execFileSync } from 'node:child_process';
import { unlinkSync, existsSync, rmSync } from 'node:fs';

const DB_PATH = './data/e2e.db';
const DB_PATH_WAL = './data/e2e.db-wal';
const DB_PATH_SHM = './data/e2e.db-shm';
const MUSIC_ROOT = './data/e2e-music';

export default async function globalSetup() {
  // Wipe any previous test db so create-admin.js starts fresh.
  for (const p of [DB_PATH, DB_PATH_WAL, DB_PATH_SHM]) {
    if (existsSync(p)) unlinkSync(p);
  }
  // Wipe any prior uploaded test music so the upload e2e starts clean.
  if (existsSync(MUSIC_ROOT)) rmSync(MUSIC_ROOT, { recursive: true, force: true });

  // Seed an admin user before the server starts.
  // The server's needsSetup() check happens per-request; seeding here means
  // setupDone is cached to true on the first request (the db is NOT empty).
  execFileSync('node', ['scripts/create-admin.js'], {
    env: {
      ...process.env,
      DATABASE_PATH: DB_PATH,
      SECRET_KEY: 'a'.repeat(64),
      ADMIN_USER: 'e2eadmin',
      ADMIN_PASS: 'e2epassword1',
      NAV_USER: 'dummy_nav_user',
      NAV_PASS: 'dummy_nav_pass'
    },
    stdio: 'inherit'
  });
}
