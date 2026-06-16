import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openDb } from './db';
import { runBackup, pruneBackups } from './backup';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bak-'));
  return () => rmSync(dir, { recursive: true, force: true });
});

describe('runBackup', () => {
  it('produces a valid sqlite snapshot', async () => {
    const dbPath = join(dir, 'live.db');
    const db = openDb(dbPath);
    db.prepare(`INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u','h','u','e')`).run();
    const out = await runBackup(db, dir);
    const copy = new Database(out, { readonly: true });
    expect((copy.prepare('SELECT COUNT(*) c FROM users').get() as any).c).toBe(1);
    copy.close();
  });
});

describe('pruneBackups', () => {
  it('keeps only the newest N backups', () => {
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `companion-2026-01-0${i + 1}T00-00-00.db`), 'x');
    pruneBackups(dir, 2);
    const left = readdirSync(dir).filter((f) => f.startsWith('companion-'));
    expect(left.length).toBe(2);
    expect(left.sort().pop()).toContain('2026-01-05');
  });

  it('ignores unrelated files', () => {
    writeFileSync(join(dir, 'notes.txt'), 'x');
    pruneBackups(dir, 1);
    expect(readdirSync(dir)).toContain('notes.txt');
  });
});
