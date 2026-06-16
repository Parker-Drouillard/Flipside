import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from './db';
import { mintInvite, listInvites, revokeInvite, checkInvite, consumeInvite, audit, listAudit } from './invites';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
  db.prepare(`INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc) VALUES ('admin','h','admin','a','e')`).run();
});

describe('invites', () => {
  it('mints a token that validates and is single-use', () => {
    const token = mintInvite(db, 1);
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(checkInvite(db, token)).toBe(true);
    consumeInvite(db, token, 'alice');
    expect(checkInvite(db, token)).toBe(false);
  });

  it('stores only the hash', () => {
    const token = mintInvite(db, 1);
    const row = db.prepare('SELECT token_hash FROM invites').get() as any;
    expect(row.token_hash).not.toBe(token);
    expect(row.token_hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects expired, revoked, and unknown tokens', () => {
    expect(checkInvite(db, 'f'.repeat(64))).toBe(false);
    const t1 = mintInvite(db, 1);
    db.prepare("UPDATE invites SET expires_at = datetime('now', '-1 hour')").run();
    expect(checkInvite(db, t1)).toBe(false);
    const t2 = mintInvite(db, 1);
    revokeInvite(db, 1, (listInvites(db).find((i) => !i.used_at && !i.revoked_at && i.expires_at > new Date().toISOString().slice(0, 19))?.id)!);
    expect(checkInvite(db, t2)).toBe(false);
  });

  it('writes audit entries', () => {
    audit(db, 'admin', 'invite.mint', 'invite 1');
    expect(listAudit(db, 10)[0]).toMatchObject({ actor: 'admin', action: 'invite.mint' });
  });
});
