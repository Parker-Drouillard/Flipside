// Usage:
//   ADMIN_USER=parker ADMIN_PASS=secret NAV_USER=parker NAV_PASS=navsecret \
//   node --env-file=.env scripts/create-admin.js
import Database from 'better-sqlite3';
import argon2 from 'argon2';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const { ADMIN_USER, ADMIN_PASS, NAV_USER, NAV_PASS, SECRET_KEY, DATABASE_PATH } = process.env;
for (const [k, v] of Object.entries({ ADMIN_USER, ADMIN_PASS, NAV_USER, NAV_PASS, SECRET_KEY })) {
  if (!v) { console.error(`Missing env var ${k}`); process.exit(1); }
}

// Must match src/lib/server/crypto.ts encryptSecret exactly.
function encryptSecret(plain, hexKey) {
  const key = Buffer.from(hexKey, 'hex');
  if (key.length !== 32) { console.error('SECRET_KEY must be 64 hex chars'); process.exit(1); }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
}

const path = DATABASE_PATH ?? './data/companion.db';
mkdirSync(dirname(path), { recursive: true });
const db = new Database(path);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
// Schema must match src/lib/server/db.ts (tables created on app boot; ensure here for first run).
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  quota_bytes INTEGER NOT NULL DEFAULT 53687091200,
  nav_user TEXT NOT NULL,
  nav_password_enc TEXT NOT NULL,
  library_path TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  disabled_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);`);

const existing = db.prepare('SELECT 1 FROM users WHERE username = ?').get(ADMIN_USER);
if (existing) {
  console.log(`User '${ADMIN_USER}' already exists in ${path}`);
  process.exit(0);
}

const hash = await argon2.hash(ADMIN_PASS);
db.prepare(
  `INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc)
   VALUES (?, ?, 'admin', ?, ?)`
).run(ADMIN_USER, hash, NAV_USER, encryptSecret(NAV_PASS, SECRET_KEY));
console.log(`Admin user '${ADMIN_USER}' created in ${path}`);
