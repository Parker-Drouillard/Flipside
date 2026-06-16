import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor } from '$lib/server/subsonic';

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);

  const body = await request.json().catch(() => ({}));
  const title: string = String(body.title ?? '').trim();
  const artist: string = String(body.artist ?? '').trim();
  const album: string = String(body.album ?? '').trim();

  if (!title) error(400, 'title required');

  const query = [artist, title].filter(Boolean).join(' ');
  const results = await subsonicFor(locals.user).search(query);
  const songs = results.song ?? [];

  // Prefer exact title+artist match (case-insensitive)
  const exact = songs.find(
    (s) =>
      s.title?.toLowerCase() === title.toLowerCase() &&
      (!artist || s.artist?.toLowerCase() === artist.toLowerCase())
  );
  const song = exact ?? songs.find((s) => s.title?.toLowerCase() === title.toLowerCase());

  if (!song) error(404, 'not indexed yet');

  return json({ song });
};
