import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { submitFeedback, listFeedback, deleteFeedback } from '$lib/server/feedback';
import { requireAdmin } from '$lib/server/admin-guard';
import { RateLimiter } from '$lib/server/rate-limit';
import nodemailer from 'nodemailer';
import type Mail from 'nodemailer/lib/mailer/index.js';

const feedbackLimiter = new RateLimiter(5, 15 * 60_000);

let smtpWarnLogged = false;

function getEnabled(): boolean {
  return (process.env.FEEDBACK_ENABLED ?? '').toLowerCase() === 'true';
}

async function sendNotify(params: {
  username: string;
  message: string;
  page: string | null;
  category?: string | null;
  itemType?: string | null;
  itemName?: string | null;
  screenshotBuf?: Buffer;
  screenshotType?: string;
}): Promise<void> {
  const smtpUrl = process.env.SMTP_URL;
  const notifyEmail = process.env.FEEDBACK_NOTIFY_EMAIL;
  if (!smtpUrl || !notifyEmail) {
    if (!smtpWarnLogged) {
      console.log('[feedback] SMTP_URL or FEEDBACK_NOTIFY_EMAIL not set — email notify disabled');
      smtpWarnLogged = true;
    }
    return;
  }
  try {
    const transport = nodemailer.createTransport(smtpUrl);
    const isReport = !!params.itemType;
    const subject = isReport
      ? `[music] problem report on ${params.itemType} from ${params.username}`
      : `[music] feedback from ${params.username}`;
    let text = params.message;
    if (params.category) text += `\n\nCategory: ${params.category}`;
    if (params.itemType) text += `\n${params.itemType}: ${params.itemName ?? params.page ?? '—'}`;
    if (params.page) text += `\n\nPage: ${params.page}`;

    const attachments: Mail.Attachment[] = [];
    if (params.screenshotBuf && params.screenshotType) {
      const ext = params.screenshotType === 'image/webp' ? 'webp'
        : params.screenshotType === 'image/jpeg' ? 'jpg' : 'png';
      attachments.push({
        filename: `screenshot.${ext}`,
        content: params.screenshotBuf,
        contentType: params.screenshotType,
      });
    }

    await transport.sendMail({ to: notifyEmail, subject, text, attachments });
  } catch (e) {
    console.error('[feedback] email notify failed:', e);
  }
}

// POST /api/feedback — multipart, auth-gated, rate-limited
export const POST: RequestHandler = async ({ locals, request }) => {
  if (!getEnabled()) error(404);
  if (!locals.user) error(401);

  const key = `feedback|user:${locals.user.id}`;
  if (!feedbackLimiter.allowed(key)) {
    error(429, 'Too many feedback submissions. Try again in 15 minutes.');
  }
  // Issue 9: record the attempt immediately (before validation / DB write)
  // so that repeated invalid submissions also consume rate-limit budget.
  feedbackLimiter.recordFailure(key);

  const contentType = request.headers.get('content-type') ?? '';
  let message = '';
  let page: string | null = null;
  let category: string | null = null;
  let itemType: string | null = null;
  let itemId: string | null = null;
  let itemName: string | null = null;
  let screenshotBuf: Buffer | undefined;
  let screenshotType: string | undefined;

  const str = (v: FormDataEntryValue | null): string | null => (v ? String(v) : null);

  if (contentType.includes('multipart/form-data')) {
    const form = await request.formData();
    message = String(form.get('message') ?? '');
    page = str(form.get('page'));
    category = str(form.get('category'));
    itemType = str(form.get('item_type'));
    itemId = str(form.get('item_id'));
    itemName = str(form.get('item_name'));
    const screenshotFile = form.get('screenshot');
    if (screenshotFile instanceof File && screenshotFile.size > 0) {
      const ab = await screenshotFile.arrayBuffer();
      screenshotBuf = Buffer.from(ab);
      screenshotType = screenshotFile.type;
    }
  } else {
    // JSON fallback (no screenshot)
    const body = await request.json().catch(() => ({}));
    message = String(body.message ?? '');
    page = body.page ? String(body.page) : null;
    category = body.category ? String(body.category) : null;
    itemType = body.item_type ? String(body.item_type) : null;
    itemId = body.item_id ? String(body.item_id) : null;
    itemName = body.item_name ? String(body.item_name) : null;
  }

  let screenshotInput: { buf: Buffer; type: 'image/png' | 'image/jpeg' | 'image/webp' } | undefined;
  if (screenshotBuf && screenshotType) {
    const t = screenshotType.toLowerCase();
    if (t === 'image/png' || t === 'image/jpeg' || t === 'image/webp') {
      screenshotInput = { buf: screenshotBuf, type: t };
    }
    // unsupported types are silently dropped (no screenshot)
  }

  const db = getDb();
  let result: { id: number };
  try {
    result = submitFeedback(db, locals.user, {
      message,
      page: page ?? undefined,
      category: category ?? undefined,
      itemType: itemType ?? undefined,
      itemId: itemId ?? undefined,
      itemName: itemName ?? undefined,
      screenshot: screenshotInput,
    });
  } catch (e: any) {
    error(400, e.message ?? 'Invalid feedback');
  }

  // Fire-and-forget email notification
  sendNotify({
    username: locals.user.username,
    message,
    page,
    category,
    itemType,
    itemName,
    screenshotBuf,
    screenshotType,
  }).catch(() => { /* already logged inside */ });

  return json({ ok: true, id: result.id }, { status: 201 });
};

// GET /api/feedback — admin only
export const GET: RequestHandler = async ({ locals, url }) => {
  if (!getEnabled()) error(404);
  requireAdmin(locals.user);
  const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get('limit') ?? '50', 10) || 50));
  const db = getDb();
  return json(listFeedback(db, limit));
};

// DELETE /api/feedback?id=N — admin only
export const DELETE: RequestHandler = async ({ locals, url }) => {
  if (!getEnabled()) error(404);
  requireAdmin(locals.user);
  const idStr = url.searchParams.get('id');
  const id = idStr ? parseInt(idStr, 10) : NaN;
  if (isNaN(id)) error(400, 'id required');
  const db = getDb();
  const ok = deleteFeedback(db, id);
  if (!ok) error(404, 'feedback not found');
  return json({ ok: true });
};
