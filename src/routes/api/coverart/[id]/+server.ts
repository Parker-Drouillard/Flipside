import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const GET: RequestHandler = async ({ params, locals, url }) => {
  if (!locals.user) error(401, 'Not signed in');
  const size = /^\d+$/.test(url.searchParams.get('size') ?? '') ? url.searchParams.get('size')! : '300';
  const upstream = await fetch(subsonicFor(locals.user).coverArtUrl(params.id, Number(size)));
  if (!upstream.ok) error(404, 'No cover art');
  return new Response(upstream.body, {
    headers: {
      'content-type': upstream.headers.get('content-type') ?? 'image/jpeg',
      'cache-control': 'private, max-age=86400'
    }
  });
};
