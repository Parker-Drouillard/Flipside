import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import NodeID3 from 'node-id3';
import type { Upload } from '@tus/server';
import { openDb, type Db } from './db';
import { createSession } from './auth';
import { incomingDir } from './uploads';
import { handleIncoming, handleCreate, handleFinish } from './tus';

vi.mock('./scan-queue', () => ({ queueScan: vi.fn() }));
import { queueScan } from './scan-queue';

let db: Db;
let root: string;
let token: string;
let seq = 0;

beforeEach(() => {
  vi.clearAllMocks();
  root = mkdtempSync(join(tmpdir(), 'tus-'));
  db = openDb(':memory:');
  process.env.MUSIC_ROOT = root;
  db.prepare(
    `INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc, quota_bytes, library_path)
     VALUES ('u','h','member','u','e', 1000000, ?)`
  ).run(join(root, 'users', 'u'));
  token = createSession(db, 1, 'test');
  return () => rmSync(root, { recursive: true, force: true });
});

function reqWith(cookie: string | null, method = 'PATCH'): Request {
  const headers: Record<string, string> = {};
  if (cookie !== null) headers.cookie = cookie;
  return new Request('http://x/api/upload/tus', { method, headers });
}

function mp3(tags: { title?: string; artist?: string; album?: string } = {}): Buffer {
  const frame = Buffer.from([0xff, 0xfb, 0x90, 0x00, ...Array(400).fill(0)]);
  return NodeID3.write(tags, frame) as Buffer;
}

/** Stage a complete upload in incomingDir the way @tus/file-store would (data file + .json sidecar). */
function stageUpload(buf: Buffer, metadata: Record<string, string>): Upload {
  const id = `up-${seq++}`;
  const dataPath = join(incomingDir(), id);
  writeFileSync(dataPath, buf);
  writeFileSync(join(incomingDir(), `${id}.json`), JSON.stringify({ id }));
  return { id, size: buf.length, offset: buf.length, metadata, storage: { type: 'file', path: dataPath } } as unknown as Upload;
}

describe('handleIncoming (auth gate)', () => {
  it('rejects a request with no session cookie', async () => {
    await expect(handleIncoming(db, reqWith(null), 'x')).rejects.toMatchObject({ status_code: 401 });
  });

  it('rejects an invalid session token', async () => {
    await expect(handleIncoming(db, reqWith('session=deadbeef'), 'x')).rejects.toMatchObject({ status_code: 401 });
  });

  it('accepts a valid session', async () => {
    await expect(handleIncoming(db, reqWith(`session=${token}`), 'x')).resolves.toBeUndefined();
  });

  it('lets CORS preflight (OPTIONS) through without auth', async () => {
    await expect(handleIncoming(db, reqWith(null, 'OPTIONS'), 'x')).resolves.toBeUndefined();
  });
});

describe('handleCreate (soft quota)', () => {
  it('rejects when the declared size exceeds remaining quota', async () => {
    const upload = { id: 'a', size: 2_000_000, offset: 0, metadata: {} } as unknown as Upload;
    await expect(handleCreate(db, upload, reqWith(`session=${token}`))).rejects.toMatchObject({ status_code: 413 });
  });

  it('passes when within quota', async () => {
    const upload = { id: 'a', size: 500, offset: 0, metadata: {} } as unknown as Upload;
    await expect(handleCreate(db, upload, reqWith(`session=${token}`))).resolves.toEqual({});
  });
});

describe('handleFinish', () => {
  it('files a tagged mp3, returns ok, triggers a scan, and removes the sidecar', async () => {
    const upload = stageUpload(mp3({ title: 'Song', artist: 'The Band', album: 'Hits' }), { filename: 'song.mp3', dest: 'personal' });
    const res = await handleFinish(db, upload, reqWith(`session=${token}`));
    expect(res.status_code).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ ok: true, filename: 'Song.mp3' });
    expect(queueScan).toHaveBeenCalledTimes(1);
    expect(existsSync(join(incomingDir(), `${upload.id}.json`))).toBe(false); // sidecar gone
    expect(existsSync(upload.storage!.path)).toBe(false); // data file renamed into library
    expect((db.prepare('SELECT used_bytes FROM users WHERE id=1').get() as any).used_bytes).toBe(upload.size);
  });

  it('maps an untagged mp3 to 422 TAGS_MISSING and does not scan', async () => {
    const upload = stageUpload(Buffer.from([0xff, 0xfb, 0x90, 0x00, ...Array(400).fill(0)]), { filename: 'x.mp3', dest: 'personal' });
    try {
      await handleFinish(db, upload, reqWith(`session=${token}`));
      throw new Error('expected handleFinish to throw');
    } catch (e: any) {
      expect(e.status_code).toBe(422);
      expect(JSON.parse(e.body).code).toBe('TAGS_MISSING');
    }
    expect(queueScan).not.toHaveBeenCalled();
    expect(existsSync(upload.storage!.path)).toBe(true); // left for retry
  });

  it('rejects when the request is unauthenticated', async () => {
    const upload = stageUpload(mp3({ title: 'S', artist: 'A', album: 'B' }), { filename: 's.mp3', dest: 'personal' });
    await expect(handleFinish(db, upload, reqWith(null))).rejects.toMatchObject({ status_code: 401 });
  });
});
