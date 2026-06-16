import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openDb } from './db';
import {
  submitFeedback,
  listFeedback,
  deleteFeedback,
  getFeedbackScreenshotPath,
  type FileOps,
} from './feedback';
import type { Db } from './db';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

// Mock file ops that capture calls without touching the real FS
function makeMockFileOps() {
  const written: { path: string; data: Buffer }[] = [];
  const unlinked: string[] = [];
  let writeError: Error | null = null;

  const ops: FileOps = {
    writeFile(p, d) {
      if (writeError) throw writeError;
      written.push({ path: p, data: d });
    },
    unlink(p) {
      unlinked.push(p);
    },
  };

  return { ops, written, unlinked, setWriteError: (e: Error) => { writeError = e; } };
}

function makePngBuf(): Buffer {
  const buf = Buffer.alloc(16);
  buf[0] = 0x89; buf[1] = 0x50; buf[2] = 0x4e; buf[3] = 0x47;
  return buf;
}

function makeJpegBuf(): Buffer {
  const buf = Buffer.alloc(16);
  buf[0] = 0xff; buf[1] = 0xd8; buf[2] = 0xff;
  return buf;
}

function makeWebpBuf(): Buffer {
  const buf = Buffer.alloc(16);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  return buf;
}

function makeUser(db: Db, username = 'alice') {
  db.prepare(
    `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES (?, 'h', ?, 'e')`
  ).run(username, username);
  const row = db.prepare('SELECT id FROM users WHERE username = ?').get(username) as { id: number };
  return { id: row.id, username };
}

describe('feedback module', () => {
  let db: Db;
  let tmpDir: string;

  beforeEach(() => {
    db = openDb(':memory:');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedback-test-'));
    process.env.FEEDBACK_DIR = tmpDir;
  });

  afterEach(() => {
    delete process.env.FEEDBACK_DIR;
    try { fs.rmSync(tmpDir, { recursive: true }); } catch { /* ignore */ }
  });

  describe('submitFeedback', () => {
    it('inserts a row and returns the id', () => {
      const user = makeUser(db);
      const mock = makeMockFileOps();
      const { id } = submitFeedback(db, user, { message: 'Great app!' }, mock.ops);
      expect(id).toBeTypeOf('number');
      const rows = listFeedback(db);
      expect(rows).toHaveLength(1);
      expect(rows[0].message).toBe('Great app!');
      expect(rows[0].username).toBe('alice');
    });

    it('trims message whitespace', () => {
      const user = makeUser(db);
      submitFeedback(db, user, { message: '  hello  ' });
      const rows = listFeedback(db);
      expect(rows[0].message).toBe('hello');
    });

    it('throws if message is empty', () => {
      const user = makeUser(db);
      expect(() => submitFeedback(db, user, { message: '   ' })).toThrow('message is required');
    });

    it('throws if message exceeds 4000 chars', () => {
      const user = makeUser(db);
      expect(() => submitFeedback(db, user, { message: 'x'.repeat(4001) })).toThrow('4000');
    });

    it('stores optional page field', () => {
      const user = makeUser(db);
      submitFeedback(db, user, { message: 'hi', page: '/album/123' });
      const rows = listFeedback(db);
      expect(rows[0].page).toBe('/album/123');
    });

    it('leaves report fields null for ordinary feedback', () => {
      const user = makeUser(db);
      submitFeedback(db, user, { message: 'plain feedback' });
      const rows = listFeedback(db);
      expect(rows[0].category).toBeNull();
      expect(rows[0].item_type).toBeNull();
      expect(rows[0].item_id).toBeNull();
      expect(rows[0].item_name).toBeNull();
    });

    it('stores problem-report fields (category + item)', () => {
      const user = makeUser(db);
      submitFeedback(db, user, {
        message: 'art is wrong',
        category: 'incorrect_art',
        itemType: 'album',
        itemId: 'al-42',
        itemName: 'Midnight Atlas',
      });
      const rows = listFeedback(db);
      expect(rows[0].category).toBe('incorrect_art');
      expect(rows[0].item_type).toBe('album');
      expect(rows[0].item_id).toBe('al-42');
      expect(rows[0].item_name).toBe('Midnight Atlas');
    });

    it('throws on an invalid category', () => {
      const user = makeUser(db);
      expect(() =>
        submitFeedback(db, user, { message: 'x', category: 'bogus' })
      ).toThrow('invalid category');
    });

    it('throws on an invalid item_type', () => {
      const user = makeUser(db);
      expect(() =>
        submitFeedback(db, user, { message: 'x', itemType: 'playlist' })
      ).toThrow('invalid item_type');
    });

    it('accepts PNG screenshot with correct magic bytes and writes file', () => {
      const user = makeUser(db);
      const mock = makeMockFileOps();
      const { id } = submitFeedback(db, user, {
        message: 'test',
        screenshot: { buf: makePngBuf(), type: 'image/png' },
      }, mock.ops);
      expect(mock.written).toHaveLength(1);
      expect(mock.written[0].path).toContain(`${id}.png`);
      const rows = listFeedback(db);
      expect(rows[0].screenshot_path).toContain(`${id}.png`);
    });

    it('accepts JPEG screenshot', () => {
      const user = makeUser(db);
      const mock = makeMockFileOps();
      submitFeedback(db, user, {
        message: 'test',
        screenshot: { buf: makeJpegBuf(), type: 'image/jpeg' },
      }, mock.ops);
      expect(mock.written).toHaveLength(1);
      expect(mock.written[0].path).toContain('.jpg');
    });

    it('accepts WebP screenshot', () => {
      const user = makeUser(db);
      const mock = makeMockFileOps();
      submitFeedback(db, user, {
        message: 'test',
        screenshot: { buf: makeWebpBuf(), type: 'image/webp' },
      }, mock.ops);
      expect(mock.written).toHaveLength(1);
      expect(mock.written[0].path).toContain('.webp');
    });

    it('throws if screenshot has wrong magic bytes for PNG', () => {
      const user = makeUser(db);
      const buf = Buffer.alloc(16); // all zeros — wrong magic
      expect(() =>
        submitFeedback(db, user, { message: 'test', screenshot: { buf, type: 'image/png' } })
      ).toThrow('PNG magic');
    });

    it('throws if screenshot has wrong magic bytes for JPEG', () => {
      const user = makeUser(db);
      const buf = Buffer.alloc(16);
      expect(() =>
        submitFeedback(db, user, { message: 'test', screenshot: { buf, type: 'image/jpeg' } })
      ).toThrow('JPEG magic');
    });

    it('throws if screenshot has wrong magic bytes for WebP', () => {
      const user = makeUser(db);
      const buf = Buffer.alloc(16);
      expect(() =>
        submitFeedback(db, user, { message: 'test', screenshot: { buf, type: 'image/webp' } })
      ).toThrow('WEBP magic');
    });

    it('throws if screenshot exceeds 5 MB', () => {
      const user = makeUser(db);
      const buf = Buffer.alloc(5 * 1024 * 1024 + 1);
      expect(() =>
        submitFeedback(db, user, { message: 'test', screenshot: { buf, type: 'image/png' } })
      ).toThrow('5 MB');
    });

    it('rolls back DB row if file write fails', () => {
      const user = makeUser(db);
      const mock = makeMockFileOps();
      mock.setWriteError(new Error('disk full'));
      expect(() =>
        submitFeedback(db, user, {
          message: 'test',
          screenshot: { buf: makePngBuf(), type: 'image/png' },
        }, mock.ops)
      ).toThrow('disk full');
      // DB row should have been cleaned up
      expect(listFeedback(db)).toHaveLength(0);
    });

    it('uses insert-then-write-then-update order (path update reflects actual id)', () => {
      const user = makeUser(db);
      const mock = makeMockFileOps();
      const { id } = submitFeedback(db, user, {
        message: 'order test',
        screenshot: { buf: makePngBuf(), type: 'image/png' },
      }, mock.ops);
      // The path written must contain the DB id
      expect(mock.written[0].path).toContain(String(id));
    });
  });

  describe('listFeedback', () => {
    it('returns items in descending order by id', () => {
      const user = makeUser(db);
      submitFeedback(db, user, { message: 'first' });
      submitFeedback(db, user, { message: 'second' });
      const rows = listFeedback(db);
      expect(rows[0].message).toBe('second');
      expect(rows[1].message).toBe('first');
    });

    it('respects the limit param', () => {
      const user = makeUser(db);
      for (let i = 0; i < 5; i++) submitFeedback(db, user, { message: `msg${i}` });
      expect(listFeedback(db, 3)).toHaveLength(3);
    });
  });

  describe('deleteFeedback', () => {
    it('removes the DB row and returns true', () => {
      const user = makeUser(db);
      const { id } = submitFeedback(db, user, { message: 'delete me' });
      const ok = deleteFeedback(db, id);
      expect(ok).toBe(true);
      expect(listFeedback(db)).toHaveLength(0);
    });

    it('returns false for non-existent id', () => {
      expect(deleteFeedback(db, 999)).toBe(false);
    });

    it('calls unlink for the screenshot file when present', () => {
      const user = makeUser(db);
      const mock = makeMockFileOps();
      const { id } = submitFeedback(db, user, {
        message: 'with screenshot',
        screenshot: { buf: makePngBuf(), type: 'image/png' },
      }, mock.ops);
      deleteFeedback(db, id, mock.ops);
      expect(mock.unlinked).toHaveLength(1);
      expect(mock.unlinked[0]).toContain(`${id}.png`);
    });

    it('does not call unlink if no screenshot', () => {
      const user = makeUser(db);
      const mock = makeMockFileOps();
      const { id } = submitFeedback(db, user, { message: 'no screenshot' }, mock.ops);
      deleteFeedback(db, id, mock.ops);
      expect(mock.unlinked).toHaveLength(0);
    });
  });

  describe('getFeedbackScreenshotPath', () => {
    it('returns null when no screenshot', () => {
      const user = makeUser(db);
      const { id } = submitFeedback(db, user, { message: 'no pic' });
      expect(getFeedbackScreenshotPath(db, id)).toBeNull();
    });

    it('returns the path when screenshot exists', () => {
      const user = makeUser(db);
      const mock = makeMockFileOps();
      const { id } = submitFeedback(db, user, {
        message: 'pic',
        screenshot: { buf: makePngBuf(), type: 'image/png' },
      }, mock.ops);
      const p = getFeedbackScreenshotPath(db, id);
      expect(p).not.toBeNull();
      expect(p).toContain(`${id}.png`);
    });

    it('returns null for unknown id', () => {
      expect(getFeedbackScreenshotPath(db, 999)).toBeNull();
    });
  });
});
