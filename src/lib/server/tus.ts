/**
 * Resumable upload server (tus protocol). Sits in front of the memory-bounded
 * finalize in uploads.ts so members can upload arbitrarily large files and whole
 * folders through the Cloudflare tunnel, which caps each request body at 100 MB —
 * tus-js-client splits files into sub-100 MB chunks and resumes after drops.
 *
 * Incomplete uploads are assembled under MUSIC_ROOT/.uploads-incoming (same
 * filesystem as the library, so finalize's rename stays atomic). Every request is
 * authenticated against the session cookie in onIncomingRequest.
 *
 * The handle* functions take an explicit `db` so they can be unit-tested against an
 * in-memory database; getTusServer() wires them to the live getDb().
 */
import { Server, type Upload } from '@tus/server';
import { FileStore } from '@tus/file-store';
import { basename, join } from 'node:path';
import { unlinkSync } from 'node:fs';
import { getDb, type Db } from './db';
import { validateSession, type SessionUser } from './auth';
import { finalizeUploadFromPath, incomingDir, checkQuota, type UploadDest } from './uploads';
import { queueScan } from './scan-queue';
import { ensurePersonalLibrary } from './provision';
import { ndAdmin } from './nd-admin';

const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

/** A thrown tus error: aborts the request and sends this status/body to the client. */
interface TusError { status_code: number; body: string }
function tusError(status_code: number, code: string, message?: string): TusError {
  return { status_code, body: JSON.stringify({ ok: false, code, ...(message ? { message } : {}) }) };
}
function isTusError(e: unknown): e is TusError {
  return !!e && typeof e === 'object' && 'status_code' in e && 'body' in e;
}

/** Map an Error message from finalize to the same client codes the legacy route uses. */
function mapUploadError(msg: string): TusError {
  if (msg.startsWith('TAGS_MISSING')) return tusError(422, 'TAGS_MISSING', msg);
  if (msg.startsWith('TAGS_UNFIXABLE')) return tusError(422, 'TAGS_UNFIXABLE', msg);
  if (msg.startsWith('TAGS_TOO_LARGE_TO_FIX')) return tusError(422, 'TAGS_TOO_LARGE_TO_FIX', msg);
  if (msg.includes('quota')) return tusError(413, 'QUOTA', msg);
  return tusError(400, 'UPLOAD_FAILED', msg);
}

/** Read the SvelteKit `session` cookie from a raw Web Request. */
function getSessionToken(req: Request): string | null {
  const raw = req.headers.get('cookie');
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === 'session') return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

export function resolveUser(db: Db, req: Request): SessionUser | null {
  const token = getSessionToken(req);
  return token ? validateSession(db, token) : null;
}

/** Auth gate — runs for every tus request. Lets CORS preflight through. */
export async function handleIncoming(db: Db, req: Request, _uploadId: string): Promise<void> {
  if (req.method === 'OPTIONS') return;
  if (!resolveUser(db, req)) throw tusError(401, 'UNAUTHORIZED');
}

/** Fail fast before any bytes transfer if the declared size already blows the quota. */
export async function handleCreate(db: Db, upload: Upload, req: Request): Promise<{ metadata?: Upload['metadata'] }> {
  const user = resolveUser(db, req);
  if (!user) throw tusError(401, 'UNAUTHORIZED');
  try {
    checkQuota(db, user.id, upload.size ?? 0);
  } catch (e: any) {
    throw tusError(413, 'QUOTA', String(e?.message ?? 'quota exceeded'));
  }
  return {};
}

/** After the final chunk: file the assembled upload into the library. */
export async function handleFinish(
  db: Db, upload: Upload, req: Request
): Promise<{ status_code: number; headers: Record<string, string>; body: string }> {
  const user = resolveUser(db, req);
  if (!user) throw tusError(401, 'UNAUTHORIZED');

  const md = upload.metadata ?? {};
  const dest: UploadDest = md.dest === 'shared' ? 'shared' : 'personal';
  const overrides = { title: md.title ?? undefined, artist: md.artist ?? undefined, album: md.album ?? undefined };
  const filename = md.filename || upload.id;
  const tempPath = upload.storage?.path;
  if (!tempPath) throw tusError(500, 'UPLOAD_FAILED', 'missing upload storage path');

  try {
    // Lazy-provision a personal library for wizard-created admins (mirrors /api/upload).
    if (dest === 'personal' && user.role === 'admin') {
      const row = db.prepare('SELECT library_path FROM users WHERE id = ?').get(user.id) as { library_path: string | null } | undefined;
      if (!row?.library_path) await ensurePersonalLibrary(db, ndAdmin(), user);
    }
    const r = await finalizeUploadFromPath(db, user.id, tempPath, upload.size ?? 0, filename, dest, overrides);
    deleteSidecar(upload.id);
    queueScan();
    return { status_code: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true, filename: basename(r.path) }) };
  } catch (e) {
    if (isTusError(e)) throw e;
    throw mapUploadError(String((e as any)?.message ?? 'upload failed'));
  }
}

/**
 * Remove the tus metadata sidecar (`<id>.json`) after a successful finalize. The
 * data file has already been renamed into the library, so the store's own remove()
 * would reject (it unlinks the data file and errors on ENOENT) — delete directly.
 */
function deleteSidecar(id: string): void {
  try { unlinkSync(join(incomingDir(), `${id}.json`)); } catch { /* best-effort */ }
}

let server: Server | null = null;
export function getTusServer(): Server {
  if (server) return server;
  server = new Server({
    path: '/api/upload/tus',
    datastore: new FileStore({ directory: incomingDir(), expirationPeriodInMilliseconds: UPLOAD_TTL_MS }),
    respectForwardedHeaders: true,
    ...(process.env.ORIGIN ? { allowedOrigins: [process.env.ORIGIN] } : {}),
    onIncomingRequest: (req, uploadId) => handleIncoming(getDb(), req, uploadId),
    onUploadCreate: (req, upload) => handleCreate(getDb(), upload, req),
    onUploadFinish: (req, upload) => handleFinish(getDb(), upload, req)
  });
  return server;
}

let cleanupTimer: ReturnType<typeof setInterval> | null = null;
/** Sweep abandoned incomplete uploads on boot and hourly thereafter. */
export function startUploadCleanup(): void {
  if (cleanupTimer) return;
  const run = () => { getTusServer().cleanUpExpiredUploads().catch(() => { /* best-effort */ }); };
  run();
  cleanupTimer = setInterval(run, 60 * 60 * 1000);
  if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();
}
