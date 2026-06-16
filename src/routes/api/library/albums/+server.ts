import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { subsonicFor, type AlbumListType } from '$lib/server/subsonic';

const TYPES = new Set(['newest', 'recent', 'frequent', 'random', 'alphabeticalByName']);

export const GET: RequestHandler = async ({ locals, url }) => {
  if (!locals.user) error(401);
  const type = url.searchParams.get('type') ?? 'newest';
  const offset = Number(url.searchParams.get('offset') ?? '0') || 0;
  const client = subsonicFor(locals.user);

  if (type === 'byGenre') {
    const genre = url.searchParams.get('genre')?.trim() ?? '';
    if (!genre) error(400, 'genre required');
    return json(await client.getAlbumsByGenre(genre, 40, offset));
  }

  if (!TYPES.has(type)) error(400, 'bad type');
  return json(await client.getAlbumList(type as AlbumListType, 40, offset));
};
