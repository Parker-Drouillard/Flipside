import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import NodeID3 from 'node-id3';
import { openDb, type Db } from './db';
import { finalizeUploadFromPath, incomingDir } from './uploads';

let db: Db;
let root: string;
let seq = 0;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'finup-'));
  db = openDb(':memory:');
  process.env.MUSIC_ROOT = root;
  db.prepare(
    `INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc, quota_bytes, library_path)
     VALUES ('u','h','member','u','e', 1000000, ?)`
  ).run(join(root, 'users', 'u'));
  return () => rmSync(root, { recursive: true, force: true });
});

/** Minimal valid MP3: ID3v2 tag prepended to one MPEG frame header. */
function mp3Buffer(tags: { title?: string; artist?: string; album?: string } = {}): Buffer {
  const frame = Buffer.from([0xff, 0xfb, 0x90, 0x00, ...Array(400).fill(0)]);
  return NodeID3.write(tags, frame) as Buffer;
}

/** Write a buffer to a fresh complete file inside incomingDir (same filesystem as the library). */
function stage(buf: Buffer): { path: string; size: number } {
  const p = join(incomingDir(), `staged-${seq++}`);
  writeFileSync(p, buf);
  return { path: p, size: buf.length };
}

describe('finalizeUploadFromPath', () => {
  it('files a tagged mp3 into Artist/Album, records provenance + usage, and consumes the temp file', async () => {
    const { path, size } = stage(mp3Buffer({ title: 'Song', artist: 'The Band', album: 'Hits' }));
    const r = await finalizeUploadFromPath(db, 1, path, size, 'song.mp3', 'personal');
    expect(r.path).toContain(join('users', 'u', 'The Band', 'Hits'));
    expect(existsSync(r.path)).toBe(true);
    expect(existsSync(path)).toBe(false); // temp renamed away
    const prov = db.prepare('SELECT * FROM file_provenance').get() as any;
    expect(prov).toMatchObject({ action: 'upload', acting_username: 'u', artist: 'The Band', source_path: 'song.mp3' });
    expect((db.prepare('SELECT used_bytes FROM users WHERE id=1').get() as any).used_bytes).toBe(size);
  });

  it('files to the shared pool when requested', async () => {
    const { path, size } = stage(mp3Buffer({ title: 'S', artist: 'A', album: 'B' }));
    const r = await finalizeUploadFromPath(db, 1, path, size, 's.mp3', 'shared');
    expect(r.path).toContain(join(root, 'shared'));
  });

  it('throws TAGS_MISSING for an untagged mp3 with no overrides and LEAVES the temp file for retry', async () => {
    const { path, size } = stage(Buffer.from([0xff, 0xfb, 0x90, 0x00, ...Array(400).fill(0)]));
    await expect(finalizeUploadFromPath(db, 1, path, size, 'x.mp3', 'personal')).rejects.toThrow(/TAGS_MISSING/);
    expect(existsSync(path)).toBe(true); // preserved so a retry-with-overrides needn't re-upload
    expect((db.prepare('SELECT used_bytes FROM users WHERE id=1').get() as any).used_bytes).toBe(0);
  });

  it('writes overridden tags for an untagged mp3 and files it under the override Artist/Album', async () => {
    const { path, size } = stage(Buffer.from([0xff, 0xfb, 0x90, 0x00, ...Array(400).fill(0)]));
    const r = await finalizeUploadFromPath(db, 1, path, size, 'x.mp3', 'personal', { title: 'Fixed', artist: 'Me', album: 'Demos' });
    const written = NodeID3.read(readFileSync(r.path));
    expect(written.title).toBe('Fixed');
    expect(written.artist).toBe('Me');
    expect(r.path).toContain(join('Me', 'Demos'));
  });

  it('throws TAGS_UNFIXABLE for an untagged non-mp3 with overrides', async () => {
    const { path, size } = stage(Buffer.from('fLaC' + '\x00'.repeat(60)));
    await expect(finalizeUploadFromPath(db, 1, path, size, 'x.flac', 'personal', { title: 'T', artist: 'A' }))
      .rejects.toThrow(/TAGS_UNFIXABLE|not a supported audio/);
  });

  it('throws TAGS_TOO_LARGE_TO_FIX when an mp3 needing tag-writing exceeds the in-memory ceiling', async () => {
    db.prepare('UPDATE users SET quota_bytes = ? WHERE id = 1').run(400 * 1024 * 1024);
    const { path } = stage(Buffer.from([0xff, 0xfb, 0x90, 0x00, ...Array(400).fill(0)]));
    const inflatedSize = 257 * 1024 * 1024; // > MAX_INMEMORY_TAG_WRITE (256 MB)
    await expect(finalizeUploadFromPath(db, 1, path, inflatedSize, 'big.mp3', 'personal', { title: 'T', artist: 'A' }))
      .rejects.toThrow(/TAGS_TOO_LARGE_TO_FIX/);
    expect(existsSync(path)).toBe(true); // not filed, not deleted
  });

  it('rejects when quota is one byte short and leaves no file behind', async () => {
    const buf = mp3Buffer({ title: 'Song', artist: 'A', album: 'B' });
    const { path, size } = stage(buf);
    db.prepare('UPDATE users SET quota_bytes = ? WHERE id = 1').run(size - 1);
    await expect(finalizeUploadFromPath(db, 1, path, size, 'song.mp3', 'personal')).rejects.toThrow(/quota/i);
    expect((db.prepare('SELECT used_bytes FROM users WHERE id=1').get() as any).used_bytes).toBe(0);
    expect(existsSync(join(root, 'users', 'u', 'A', 'B', 'Song.mp3'))).toBe(false);
  });
});
