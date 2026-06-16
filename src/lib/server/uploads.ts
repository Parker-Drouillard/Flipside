import {
  mkdirSync, writeFileSync, renameSync, existsSync, mkdtempSync, rmSync, unlinkSync,
  openSync, readSync, closeSync, statSync
} from 'node:fs';
import { join } from 'node:path';
import { parseFile } from 'music-metadata';
import NodeID3 from 'node-id3';
import type { Db } from './db';
import { shareLocalFile, userHasAutoShare } from './shared-pool';

export type UploadDest = 'personal' | 'shared';
export type AudioType = 'mp3' | 'flac' | 'ogg' | 'm4a';

export interface TagOverrides { title?: string; artist?: string; album?: string; }

// node-id3 buffers the whole file into memory to rewrite tags, so we only attempt
// server-side tag-writing on reasonably small files; larger ones must be tagged
// locally and re-uploaded (TAGS_TOO_LARGE_TO_FIX).
const MAX_INMEMORY_TAG_WRITE = 256 * 1024 * 1024;

export function sniffAudioType(buf: Buffer): AudioType | null {
  if (buf.length < 4) return null;
  if (buf.slice(0, 3).toString('latin1') === 'ID3') return 'mp3';
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3';
  if (buf.slice(0, 4).toString('latin1') === 'fLaC') return 'flac';
  if (buf.slice(0, 4).toString('latin1') === 'OggS') return 'ogg';
  if (buf.length >= 12 && buf.slice(4, 8).toString('latin1') === 'ftyp') return 'm4a';
  return null;
}

/** Sniff the audio type by reading only the first bytes of a file (memory-safe for huge files). */
export async function sniffAudioTypeFromPath(path: string): Promise<AudioType | null> {
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(16);
    const n = readSync(fd, head, 0, 16, 0);
    return sniffAudioType(head.subarray(0, n));
  } finally {
    closeSync(fd);
  }
}

/**
 * Directory where resumable (tus) and buffered uploads are assembled before being
 * filed into the library. MUST live on the same filesystem as MUSIC_ROOT so the
 * final move is an atomic rename (a cross-device rename throws EXDEV). An empty
 * `.ndignore` keeps Navidrome from indexing in-flight files (library 1 spans the
 * whole /music tree, so this dir would otherwise be scanned).
 */
export function incomingDir(): string {
  const dir = join(musicRoot(), '.uploads-incoming');
  mkdirSync(dir, { recursive: true });
  const ndignore = join(dir, '.ndignore');
  if (!existsSync(ndignore)) writeFileSync(ndignore, '');
  return dir;
}

export function sanitizeSegment(s: string): string {
  const cleaned = s
    .replace(/[^a-zA-Z0-9 ._'()&,\-]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim();
  // Prevent hidden-file names (leading dot).
  return cleaned.replace(/^\./, '_') || 'Unknown';
}

export function checkQuota(db: Db, userId: number, incomingBytes: number): void {
  const row = db.prepare('SELECT quota_bytes, used_bytes FROM users WHERE id = ?').get(userId) as any;
  if (!row) throw new Error('user not found');
  if (row.used_bytes + incomingBytes > row.quota_bytes) {
    throw new Error(`quota exceeded: this upload needs ${incomingBytes} bytes but only ${Math.max(0, row.quota_bytes - row.used_bytes)} remain`);
  }
}

export function addUsage(db: Db, userId: number, bytes: number): void {
  db.prepare('UPDATE users SET used_bytes = MAX(0, used_bytes + ?) WHERE id = ?').run(bytes, userId);
}

interface UserRow { id: number; username: string; library_path: string | null; }

function musicRoot(): string {
  return process.env.MUSIC_ROOT ?? '/music';
}

function destDir(user: UserRow, dest: UploadDest): string {
  if (dest === 'shared') return join(musicRoot(), 'shared');
  if (!user.library_path) throw new Error('user has no personal library folder');
  return user.library_path;
}

/** Returns a path that does not exist yet, suffixing " (2)", " (3)", ... before the extension. */
function unusedPath(dir: string, base: string, ext: string): string {
  let p = join(dir, `${base}.${ext}`);
  for (let n = 2; existsSync(p); n++) p = join(dir, `${base} (${n}).${ext}`);
  return p;
}

/**
 * File an already-assembled upload (a complete file on disk) into the library.
 * Memory-safe for arbitrarily large files: tags are read with a streaming parser
 * and the file is moved into place with a rename, never buffered.
 *
 * `tempFilePath` MUST live on the same filesystem as MUSIC_ROOT (use incomingDir()).
 * On a tag/quota error before the move, the temp file is left untouched so the
 * caller (e.g. the tus layer or its expiry sweep) owns its lifecycle.
 */
export async function finalizeUploadFromPath(
  db: Db,
  userId: number,
  tempFilePath: string,
  size: number,
  originalName: string,
  dest: UploadDest,
  overrides?: TagOverrides
): Promise<{ path: string }> {
  const user = db.prepare('SELECT id, username, library_path FROM users WHERE id = ?').get(userId) as UserRow;
  if (!user) throw new Error('user not found');

  const type = await sniffAudioTypeFromPath(tempFilePath);
  if (!type) throw new Error('not a supported audio file (mp3/flac/m4a/ogg)');
  checkQuota(db, userId, size);

  // Read tags with a streaming parser — hard gate: if music-metadata cannot parse
  // the file as a known audio format, reject it entirely.  A truly untagged-but-valid
  // audio file parses fine with empty common tags (TAGS_MISSING path below still works).
  let meta: { title?: string; artist?: string; album?: string; year?: number; mbid?: string; track?: number } = {};
  try {
    const parsed = await parseFile(tempFilePath, { duration: false });
    if (!parsed.format.container) {
      throw new Error('not a supported audio file (mp3/flac/m4a/ogg)');
    }
    meta = {
      title: parsed.common.title,
      artist: parsed.common.artist ?? parsed.common.albumartist,
      album: parsed.common.album,
      year: parsed.common.year,
      mbid: parsed.common.musicbrainz_recordingid,
      track: parsed.common.track?.no ?? undefined
    };
  } catch (e: any) {
    throw new Error('not a supported audio file (mp3/flac/m4a/ogg)');
  }

  let workingSize = size;
  if (!meta.title || !meta.artist) {
    if (overrides?.title && overrides?.artist) {
      if (type !== 'mp3') throw new Error('TAGS_UNFIXABLE: only mp3 tags can be written here — tag this file locally and re-upload');
      if (size > MAX_INMEMORY_TAG_WRITE) throw new Error('TAGS_TOO_LARGE_TO_FIX: file too large to tag on the server — tag it locally and re-upload');
      const written = NodeID3.update(
        { title: overrides.title, artist: overrides.artist, album: overrides.album ?? 'Unknown Album' },
        tempFilePath
      );
      if (written !== true) throw new Error('failed to write tags');
      meta = { ...meta, title: overrides.title, artist: overrides.artist, album: overrides.album ?? 'Unknown Album' };
      workingSize = statSync(tempFilePath).size; // size changed slightly
      checkQuota(db, userId, workingSize);
    } else {
      throw new Error('TAGS_MISSING: file has no title/artist tags');
    }
  }

  // File it: <dest>/<Artist>/<Album>/<track? >Title.<ext>
  const artistDir = sanitizeSegment(meta.artist!);
  const albumDir = sanitizeSegment(meta.album ?? 'Unknown Album');
  const baseName = `${meta.track ? String(meta.track).padStart(2, '0') + ' - ' : ''}${sanitizeSegment(meta.title!)}`;
  const dir = join(destDir(user, dest), artistDir, albumDir);
  mkdirSync(dir, { recursive: true });

  // The temp file is already complete and on the same filesystem, so this rename
  // is atomic and never buffers the file.
  const finalPath = unusedPath(dir, baseName, type);
  renameSync(tempFilePath, finalPath);

  try {
    db.transaction(() => {
      db.prepare(
        `INSERT INTO file_provenance (file_path, mbid, artist, title, album, action, acting_username, source_path, size_bytes)
         VALUES (?, ?, ?, ?, ?, 'upload', ?, ?, ?)`
      ).run(finalPath, meta.mbid ?? null, meta.artist ?? null, meta.title ?? null, meta.album ?? null,
            user.username, originalName, workingSize);
      const r = db.prepare(
        'UPDATE users SET used_bytes = used_bytes + ? WHERE id = ? AND used_bytes + ? <= quota_bytes'
      ).run(workingSize, userId, workingSize);
      if (r.changes !== 1) throw new Error('quota exceeded');
    })();
  } catch (e) {
    // Roll back: the transaction was aborted, but the file is already on disk.
    try { unlinkSync(finalPath); } catch { /* best-effort */ }
    throw e;
  }

  // Continuous auto-share: if this user keeps their whole library in the pool,
  // also file the just-uploaded song into shared/. Routed through shareLocalFile
  // (→ findSharedDuplicate first) so it's quota-aware and never double-copies.
  // Best-effort: a share failure must never fail the upload itself.
  try {
    if (userHasAutoShare(db, userId)) {
      shareLocalFile(db, userId, {
        localPath: finalPath,
        artist: meta.artist ?? null, title: meta.title ?? null,
        album: meta.album ?? null, mbid: meta.mbid ?? null
      });
    }
  } catch (e) {
    console.error(`upload.auto-share[${user.username}]: failed`, e);
  }

  return { path: finalPath };
}

/**
 * Single-shot upload from an in-memory buffer (legacy /api/upload path). Writes the
 * buffer to a temp file on the MUSIC_ROOT filesystem, then routes through the same
 * memory-bounded finalize so all upload paths share one code path.
 */
export async function fileUpload(
  db: Db,
  userId: number,
  buf: Buffer,
  originalName: string,
  dest: UploadDest,
  overrides?: TagOverrides
): Promise<{ path: string }> {
  // Fail fast on non-audio before touching disk.
  if (!sniffAudioType(buf)) throw new Error('not a supported audio file (mp3/flac/m4a/ogg)');

  const tmpDir = mkdtempSync(join(incomingDir(), 'buf-'));
  const tmpFile = join(tmpDir, 'incoming');
  try {
    writeFileSync(tmpFile, buf);
    return await finalizeUploadFromPath(db, userId, tmpFile, buf.length, originalName, dest, overrides);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}
