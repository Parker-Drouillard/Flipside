import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { basename } from 'node:path';
import { getDb } from '$lib/server/db';
import { fileUpload, type UploadDest } from '$lib/server/uploads';
import { queueScan } from '$lib/server/scan-queue';
import { ensurePersonalLibrary } from '$lib/server/provision';
import { ndAdmin } from '$lib/server/nd-admin';

const MAX_UPLOAD = 500 * 1024 * 1024; // hard per-request cap, quotas are the real limit

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const form = await request.formData().catch(() => null);
  if (!form) error(400, 'multipart form expected');
  const file = form.get('file');
  if (!(file instanceof File)) error(400, 'file field required');
  if (file.size > MAX_UPLOAD) error(413, 'file too large');
  const dest = (form.get('dest') === 'shared' ? 'shared' : 'personal') as UploadDest;
  const overrides = {
    title: String(form.get('title') ?? '') || undefined,
    artist: String(form.get('artist') ?? '') || undefined,
    album: String(form.get('album') ?? '') || undefined
  };

  const db = getDb();
  const user = locals.user;

  // Lazy-provision personal library for wizard-created admins who skipped the
  // normal member provisioning path (only needed for personal uploads).
  if (dest === 'personal' && user.role === 'admin') {
    const row = db.prepare('SELECT library_path FROM users WHERE id = ?').get(user.id) as { library_path: string | null } | undefined;
    if (!row?.library_path) {
      try {
        await ensurePersonalLibrary(db, ndAdmin(), user);
      } catch (e: any) {
        return json({ ok: false, message: `Could not provision personal library: ${e?.message ?? 'unknown error'}` }, { status: 500 });
      }
    }
  }

  const buf = Buffer.from(await file.arrayBuffer());
  try {
    const r = await fileUpload(db, user.id, buf, file.name, dest, overrides);
    queueScan();
    return json({ ok: true, filename: basename(r.path) });
  } catch (e: any) {
    const msg = String(e?.message ?? 'upload failed');
    if (msg.startsWith('TAGS_MISSING')) return json({ ok: false, code: 'TAGS_MISSING' }, { status: 422 });
    if (msg.startsWith('TAGS_UNFIXABLE')) return json({ ok: false, code: 'TAGS_UNFIXABLE', message: msg }, { status: 422 });
    if (msg.includes('quota')) return json({ ok: false, code: 'QUOTA', message: msg }, { status: 413 });
    return json({ ok: false, message: msg }, { status: 400 });
  }
};
