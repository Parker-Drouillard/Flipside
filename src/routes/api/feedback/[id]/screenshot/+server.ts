import { error } from '@sveltejs/kit';
import { createReadStream, existsSync } from 'node:fs';
import { extname } from 'node:path';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { getFeedbackScreenshotPath } from '$lib/server/feedback';
import { requireAdmin } from '$lib/server/admin-guard';

function getEnabled(): boolean {
  return (process.env.FEEDBACK_ENABLED ?? '').toLowerCase() === 'true';
}

const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
};

export const GET: RequestHandler = async ({ locals, params }) => {
  if (!getEnabled()) error(404);
  requireAdmin(locals.user);

  const id = parseInt(params.id, 10);
  if (isNaN(id)) error(400, 'invalid id');

  const db = getDb();
  const filePath = getFeedbackScreenshotPath(db, id);
  if (!filePath) error(404, 'no screenshot for this feedback');
  if (!existsSync(filePath)) error(404, 'screenshot file not found on disk');

  const ext = extname(filePath).toLowerCase();
  const contentType = EXT_TO_MIME[ext] ?? 'application/octet-stream';

  // Stream the file as a ReadableStream
  const nodeStream = createReadStream(filePath);
  const webStream = new ReadableStream({
    start(controller) {
      nodeStream.on('data', (chunk) => {
        controller.enqueue(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      });
      nodeStream.on('end', () => controller.close());
      nodeStream.on('error', (e) => controller.error(e));
    },
    cancel() {
      nodeStream.destroy();
    },
  });

  return new Response(webStream, {
    headers: { 'content-type': contentType },
  });
};
