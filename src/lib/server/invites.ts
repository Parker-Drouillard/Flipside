import { createHash, randomBytes } from 'node:crypto';
import type { Db } from './db';

const INVITE_DAYS = 7;

export interface InviteRow {
  id: number;
  token_hash: string;
  created_by: number;
  expires_at: string;
  used_by_username: string | null;
  used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

const hash = (t: string) => createHash('sha256').update(t).digest('hex');

export function mintInvite(db: Db, createdBy: number): string {
  const token = randomBytes(32).toString('hex');
  db.prepare(
    `INSERT INTO invites (token_hash, created_by, expires_at)
     VALUES (?, ?, datetime('now', '+${INVITE_DAYS} days'))`
  ).run(hash(token), createdBy);
  return token;
}

export function listInvites(db: Db): InviteRow[] {
  return db.prepare('SELECT * FROM invites ORDER BY created_at DESC, id DESC').all() as InviteRow[];
}

export function revokeInvite(db: Db, _adminId: number, inviteId: number): boolean {
  const r = db.prepare("UPDATE invites SET revoked_at = datetime('now') WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL").run(inviteId);
  return r.changes > 0;
}

function liveInvite(db: Db, token: string): InviteRow | undefined {
  return db
    .prepare(
      `SELECT * FROM invites
       WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > datetime('now')`
    )
    .get(hash(token)) as InviteRow | undefined;
}

export function checkInvite(db: Db, token: string): boolean {
  return !!liveInvite(db, token);
}

/** Marks the invite used; throws if it is no longer redeemable (race-safe). */
export function consumeInvite(db: Db, token: string, usedByUsername: string): void {
  const r = db
    .prepare(
      `UPDATE invites SET used_at = datetime('now'), used_by_username = ?
       WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > datetime('now')`
    )
    .run(usedByUsername, hash(token));
  if (r.changes !== 1) throw new Error('invite no longer valid');
}

export function audit(db: Db, actor: string, action: string, detail?: string): void {
  db.prepare('INSERT INTO audit_log (actor, action, detail) VALUES (?, ?, ?)').run(actor, action, detail ?? null);
}

export function listAudit(db: Db, limit = 100): Array<{ actor: string; action: string; detail: string | null; created_at: string }> {
  return db.prepare('SELECT actor, action, detail, created_at FROM audit_log ORDER BY id DESC LIMIT ?').all(limit) as any;
}
