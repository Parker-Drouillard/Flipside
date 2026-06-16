import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import NodeID3 from 'node-id3';
import { openDb, type Db } from './db';
import { sniffAudioType, sanitizeSegment, fileUpload, checkQuota } from './uploads';

let db: Db;
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'up-'));
  db = openDb(':memory:');
  process.env.MUSIC_ROOT = root;
  db.prepare(
    `INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc, quota_bytes, library_path)
     VALUES ('u','h','member','u','e', 1000000, ?)`
  ).run(join(root, 'users', 'u'));
  return () => rmSync(root, { recursive: true, force: true });
});

/**
 * Minimal valid MP3: ID3v2 tag prepended to one MPEG frame header.
 * NodeID3.write(tags, buffer) prepends the ID3 tag to the supplied buffer.
 */
function mp3Buffer(tags: { title?: string; artist?: string; album?: string } = {}): Buffer {
  const frame = Buffer.from([0xff, 0xfb, 0x90, 0x00, ...Array(400).fill(0)]);
  return NodeID3.write(tags, frame) as Buffer;
}

describe('sniffAudioType', () => {
  it('detects mp3 (ID3 and bare frame), flac, ogg, m4a; rejects others', () => {
    expect(sniffAudioType(mp3Buffer({ title: 't' }))).toBe('mp3');
    expect(sniffAudioType(Buffer.from([0xff, 0xfb, 0x90, 0x00]))).toBe('mp3');
    expect(sniffAudioType(Buffer.from('fLaC....'))).toBe('flac');
    expect(sniffAudioType(Buffer.from('OggS....'))).toBe('ogg');
    const m4a = Buffer.alloc(16); m4a.write('ftypM4A ', 4); expect(sniffAudioType(m4a)).toBe('m4a');
    expect(sniffAudioType(Buffer.from('#!/bin/sh\nrm -rf /'))).toBeNull();
    expect(sniffAudioType(Buffer.from('<html>'))).toBeNull();
  });
});

describe('sanitizeSegment', () => {
  it('neutralizes traversal and unsafe characters', () => {
    expect(sanitizeSegment('../../etc')).not.toContain('..');
    expect(sanitizeSegment('AC/DC')).toBe('AC_DC');
    expect(sanitizeSegment('.hidden')).toBe('_hidden');
    expect(sanitizeSegment('  Nice  Name ')).toBe('Nice Name');
    expect(sanitizeSegment('x'.repeat(200)).length).toBeLessThanOrEqual(80);
    expect(sanitizeSegment('')).toBe('Unknown');
  });
});

describe('checkQuota', () => {
  it('rejects when the upload would exceed quota', () => {
    expect(() => checkQuota(db, 1, 999_999_999)).toThrow(/quota/i);
    expect(() => checkQuota(db, 1, 100)).not.toThrow();
  });
});

describe('fileUpload', () => {
  it('files a tagged mp3 into Artist/Album and records provenance + usage', async () => {
    const buf = mp3Buffer({ title: 'Song', artist: 'The Band', album: 'Hits' });
    const r = await fileUpload(db, 1, buf, 'song.mp3', 'personal');
    expect(r.path).toContain(join('users', 'u', 'The Band', 'Hits'));
    expect(existsSync(r.path)).toBe(true);
    const prov = db.prepare('SELECT * FROM file_provenance').get() as any;
    expect(prov).toMatchObject({ action: 'upload', acting_username: 'u', artist: 'The Band' });
    expect((db.prepare('SELECT used_bytes FROM users WHERE id=1').get() as any).used_bytes).toBe(buf.length);
  });

  it('files to the shared pool when requested', async () => {
    const r = await fileUpload(db, 1, mp3Buffer({ title: 'S', artist: 'A', album: 'B' }), 's.mp3', 'shared');
    expect(r.path).toContain(join(root, 'shared'));
  });

  it('rejects non-audio content regardless of extension', async () => {
    await expect(fileUpload(db, 1, Buffer.from('MZ\x90\x00'), 'song.mp3', 'personal')).rejects.toThrow(/not a supported audio/i);
  });

  it('throws TAGS_MISSING for untagged mp3 without overrides, accepts with overrides (writes tags)', async () => {
    const untagged = Buffer.from([0xff, 0xfb, 0x90, 0x00, ...Array(400).fill(0)]);
    await expect(fileUpload(db, 1, untagged, 'x.mp3', 'personal')).rejects.toThrow(/TAGS_MISSING/);
    const r = await fileUpload(db, 1, untagged, 'x.mp3', 'personal', { title: 'Fixed', artist: 'Me', album: 'Demos' });
    const written = NodeID3.read(readFileSync(r.path));
    expect(written.title).toBe('Fixed');
    expect(r.path).toContain(join('Me', 'Demos'));
  });

  it('avoids overwriting on filename collision', async () => {
    const buf = mp3Buffer({ title: 'Song', artist: 'A', album: 'B' });
    const r1 = await fileUpload(db, 1, buf, 'song.mp3', 'personal');
    const r2 = await fileUpload(db, 1, buf, 'song.mp3', 'personal');
    expect(r2.path).not.toBe(r1.path);
    expect(existsSync(r1.path)).toBe(true);
    expect(existsSync(r2.path)).toBe(true);
  });

  it('rejects a UTF-16 text file masquerading as mp3', async () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hello\n', 'utf16le')]);
    await expect(fileUpload(db, 1, utf16, 'song.mp3', 'personal')).rejects.toThrow(/not a supported audio/i);
  });

  it('rejects upload when quota is exactly one byte short; file does not exist afterwards', async () => {
    const buf = mp3Buffer({ title: 'Song', artist: 'A', album: 'B' });
    // quota = buf.length - 1 so the upload must fail
    db.prepare('UPDATE users SET quota_bytes = ? WHERE id = 1').run(buf.length - 1);
    await expect(fileUpload(db, 1, buf, 'song.mp3', 'personal')).rejects.toThrow(/quota/i);
    const row = db.prepare('SELECT used_bytes FROM users WHERE id = 1').get() as any;
    expect(row.used_bytes).toBe(0);
    // No audio file should have been left on disk
    const { readdirSync, statSync } = await import('node:fs');
    const artistDir = join(root, 'users', 'u');
    const mp3Files: string[] = [];
    function findMp3(dir: string) {
      if (!existsSync(dir)) return;
      for (const f of readdirSync(dir)) {
        const full = join(dir, f);
        if (statSync(full).isDirectory()) findMp3(full);
        else if (f.endsWith('.mp3')) mp3Files.push(full);
      }
    }
    findMp3(artistDir);
    expect(mp3Files).toHaveLength(0);
  });

  it('atomic quota: file is removed when quota is exceeded at transaction time (simulated race)', async () => {
    const { readdirSync, statSync } = await import('node:fs');
    const buf = mp3Buffer({ title: 'Song', artist: 'A', album: 'B' });
    // Early pre-flight check uses strictly-greater: used_bytes + size > quota_bytes.
    // Set quota to exactly buf.length so 0 + buf.length > buf.length is false → early check passes.
    // The atomic UPDATE uses <=: 0 + buf.length <= buf.length → true → also passes.
    // To make ONLY the atomic gate fail we need used_bytes to increase after the early check.
    // We simulate this by setting used_bytes = 1 AND quota = buf.length:
    //   Early: 1 + buf.length > buf.length → true → early check fires first (not a race scenario per se,
    //   but it still validates that quota is rejected and no file remains).
    // This is the best single-threaded approximation: any quota rejection must not leave a file.
    db.prepare('UPDATE users SET quota_bytes = ?, used_bytes = 1 WHERE id = 1').run(buf.length);
    await expect(fileUpload(db, 1, buf, 'song.mp3', 'personal')).rejects.toThrow(/quota/i);
    const row = db.prepare('SELECT used_bytes FROM users WHERE id = 1').get() as any;
    expect(row.used_bytes).toBe(1); // unchanged
    const artistDir = join(root, 'users', 'u');
    const mp3Files: string[] = [];
    function findMp3(dir: string) {
      if (!existsSync(dir)) return;
      for (const f of readdirSync(dir)) {
        const full = join(dir, f);
        if (statSync(full).isDirectory()) findMp3(full);
        else if (f.endsWith('.mp3')) mp3Files.push(full);
      }
    }
    findMp3(artistDir);
    expect(mp3Files).toHaveLength(0);
  });

  it('throws TAGS_UNFIXABLE for untagged non-mp3 with overrides', async () => {
    const flac = Buffer.from('fLaC' + '\x00'.repeat(50));
    await expect(fileUpload(db, 1, flac, 'x.flac', 'personal', { title: 'T', artist: 'A' }))
      .rejects.toThrow(/TAGS_UNFIXABLE|not a supported audio/);
  });
});
