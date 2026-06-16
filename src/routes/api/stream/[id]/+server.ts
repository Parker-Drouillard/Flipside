import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor, streamParamsForQuality, pickQuality } from '$lib/server/subsonic';
import { getDb } from '$lib/server/db';
import { trackStream } from '$lib/server/stream-tracker';

const PASS_HEADERS = ['content-type', 'content-length', 'accept-ranges', 'content-range'];

export const GET: RequestHandler = async ({ params, locals, request, url }) => {
  if (!locals.user) error(401, 'Not signed in');

  // Effective quality: a per-request `?q=` (the player's "Request lossless"
  // toggle) overrides the user's stored stream_quality setting.
  const stored = (
    getDb().prepare('SELECT stream_quality FROM users WHERE id = ?').get(locals.user.id) as
      | { stream_quality?: string }
      | undefined
  )?.stream_quality;
  const streamOpts = streamParamsForQuality(pickQuality(stored, url.searchParams.get('q')));

  const range = request.headers.get('range');
  const upstream = await fetch(subsonicFor(locals.user).streamUrl(params.id, streamOpts), {
    headers: range ? { Range: range } : {}
  });
  // 2xx (including 206 partial content) passes through; only error on non-ok responses
  if (!upstream.ok) error(upstream.status as any, 'Upstream stream error');

  const headers = new Headers();
  for (const h of PASS_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  // Wrap the proxied body so this in-flight stream is counted until it finishes
  // or the client disconnects — the deploy drains to zero before stopping an
  // instance, so a deploy never cuts someone's music mid-track.
  return new Response(trackStream(upstream.body), { status: upstream.status, headers });
};
