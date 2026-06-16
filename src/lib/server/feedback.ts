import { writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Db } from './db';
import { REPORT_CATEGORY_VALUES, REPORT_ITEM_TYPES } from '../reports';

export interface FeedbackUser {
  id: number;
  username: string;
}

export interface ScreenshotInput {
  buf: Buffer;
  type: 'image/png' | 'image/jpeg' | 'image/webp';
}

export interface FeedbackInput {
  message: string;
  page?: string;
  /** Problem-report fields (NULL for ordinary feedback). */
  category?: string;
  itemType?: string;
  itemId?: string;
  itemName?: string;
  screenshot?: ScreenshotInput;
}

export interface FeedbackRow {
  id: number;
  user_id: number | null;
  username: string;
  message: string;
  page: string | null;
  category: string | null;
  item_type: string | null;
  item_id: string | null;
  item_name: string | null;
  screenshot_path: string | null;
  created_at: string;
}

// Injectable file ops for testing
export interface FileOps {
  writeFile: (path: string, data: Buffer) => void;
  unlink: (path: string) => void;
}

const defaultFileOps: FileOps = {
  writeFile: (p, d) => writeFileSync(p, d),
  unlink: (p) => { try { unlinkSync(p); } catch { /* ignore */ } },
};

const MAX_MESSAGE = 4000;
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_ITEM_FIELD = 512;

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

/**
 * Validate screenshot magic bytes.
 * PNG:  \x89PNG
 * JPEG: \xff\xd8\xff
 * WebP: RIFF....WEBP
 */
function validateMagicBytes(buf: Buffer, type: string): void {
  if (buf.length < 12) throw new Error('screenshot too small');
  if (type === 'image/png') {
    if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
      throw new Error('screenshot does not match PNG magic bytes');
    }
  } else if (type === 'image/jpeg') {
    if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
      throw new Error('screenshot does not match JPEG magic bytes');
    }
  } else if (type === 'image/webp') {
    if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') {
      throw new Error('screenshot does not match WEBP magic bytes (no RIFF header)');
    }
    if (buf.subarray(8, 12).toString('ascii') !== 'WEBP') {
      throw new Error('screenshot does not match WEBP magic bytes (no WEBP marker)');
    }
  } else {
    throw new Error(`unsupported screenshot type: ${type}`);
  }
}

export function getFeedbackDir(): string {
  const dbPath = process.env.DATABASE_PATH ?? './data/companion.db';
  const base = process.env.FEEDBACK_DIR ?? join(dirname(dbPath), 'feedback');
  mkdirSync(base, { recursive: true });
  return base;
}

export function submitFeedback(
  db: Db,
  user: FeedbackUser,
  input: FeedbackInput,
  fileOps: FileOps = defaultFileOps
): { id: number } {
  const message = input.message.trim();
  if (!message) throw new Error('message is required');
  if (message.length > MAX_MESSAGE) throw new Error(`message exceeds ${MAX_MESSAGE} characters`);

  const page = input.page ?? null;

  // Validate the optional problem-report fields.
  const category = input.category ?? null;
  if (category !== null && !REPORT_CATEGORY_VALUES.includes(category)) {
    throw new Error(`invalid category: ${category}`);
  }
  const itemType = input.itemType ?? null;
  if (itemType !== null && !(REPORT_ITEM_TYPES as readonly string[]).includes(itemType)) {
    throw new Error(`invalid item_type: ${itemType}`);
  }
  const itemId = input.itemId ? input.itemId.slice(0, MAX_ITEM_FIELD) : null;
  const itemName = input.itemName ? input.itemName.slice(0, MAX_ITEM_FIELD) : null;

  // Validate screenshot before any DB write
  if (input.screenshot) {
    const { buf, type } = input.screenshot;
    if (buf.byteLength > MAX_SCREENSHOT_BYTES) {
      throw new Error('screenshot exceeds 5 MB limit');
    }
    validateMagicBytes(buf, type);
  }

  // Insert row first to get the id
  const result = db
    .prepare(
      `INSERT INTO feedback (user_id, username, message, page, category, item_type, item_id, item_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(user.id, user.username, message, page, category, itemType, itemId, itemName);

  const id = result.lastInsertRowid as number;

  if (input.screenshot) {
    const { buf, type } = input.screenshot;
    const ext = MIME_TO_EXT[type] ?? 'bin';
    const dir = getFeedbackDir();
    const filePath = join(dir, `${id}.${ext}`);

    try {
      fileOps.writeFile(filePath, buf);
      db.prepare(`UPDATE feedback SET screenshot_path = ? WHERE id = ?`).run(filePath, id);
    } catch (err) {
      // Roll back file write if it partially succeeded, then clean up DB row
      try { fileOps.unlink(filePath); } catch { /* ignore */ }
      db.prepare(`DELETE FROM feedback WHERE id = ?`).run(id);
      throw err;
    }
  }

  return { id };
}

export function listFeedback(db: Db, limit = 50): FeedbackRow[] {
  return db
    .prepare(
      `SELECT id, user_id, username, message, page, category, item_type, item_id, item_name,
              screenshot_path, created_at
       FROM feedback ORDER BY id DESC LIMIT ?`
    )
    .all(limit) as FeedbackRow[];
}

export function deleteFeedback(
  db: Db,
  id: number,
  fileOps: FileOps = defaultFileOps
): boolean {
  const row = db
    .prepare(`SELECT screenshot_path FROM feedback WHERE id = ?`)
    .get(id) as { screenshot_path: string | null } | undefined;

  if (!row) return false;

  db.prepare(`DELETE FROM feedback WHERE id = ?`).run(id);

  if (row.screenshot_path) {
    fileOps.unlink(row.screenshot_path);
  }

  return true;
}

export function getFeedbackScreenshotPath(db: Db, id: number): string | null {
  const row = db
    .prepare(`SELECT screenshot_path FROM feedback WHERE id = ?`)
    .get(id) as { screenshot_path: string | null } | undefined;
  return row?.screenshot_path ?? null;
}
