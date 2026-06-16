import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { createStation, listStations, recordFeedback } from '$lib/server/stations';

export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.user) error(401);
  return json(listStations(getDb(), locals.user.id));
};

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const name = String(body.name ?? '').trim().slice(0, 80);
  if (!name) error(400, 'name required');

  // Validate seed before any DB write to prevent orphan stations.
  const seed = body.seed;
  if (seed != null) {
    if (typeof seed !== 'object' || Array.isArray(seed) || typeof seed.trackId !== 'string' || !seed.trackId.trim()) {
      error(400, 'seed.trackId required');
    }
  }

  const db = getDb();
  const id = createStation(db, locals.user.id, name);

  // Optional seed: record the seeding track as a 'like' to bias the station.
  if (seed != null) {
    const trackId = String(seed.trackId).trim();
    recordFeedback(db, locals.user.id, id, {
      trackId,
      action: 'like',
      mbid: seed.mbid != null ? String(seed.mbid) : null,
      artist: seed.artist != null ? String(seed.artist) : null,
      title: seed.title != null ? String(seed.title) : null,
      album: seed.album != null ? String(seed.album) : null,
      genre: seed.genre != null ? String(seed.genre) : null,
      year: seed.year != null ? Number(seed.year) : null
    });
  }

  return json({ id, name }, { status: 201 });
};
