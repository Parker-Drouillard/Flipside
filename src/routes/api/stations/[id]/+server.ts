import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { getStation, updateStation, deleteStation } from '$lib/server/stations';

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  if (!locals.user) error(401);
  const id = Number(params.id);
  const db = getDb();
  if (!getStation(db, locals.user.id, id)) error(404, 'station not found');
  const body = await request.json().catch(() => ({}));
  updateStation(db, locals.user.id, id, {
    name: typeof body.name === 'string' ? body.name.trim().slice(0, 80) || undefined : undefined,
    temperature: typeof body.temperature === 'number' ? body.temperature : undefined
  });
  const updated = getStation(db, locals.user.id, id);
  if (!updated) error(404, 'station not found');
  return json(updated);
};

export const DELETE: RequestHandler = async ({ locals, params }) => {
  if (!locals.user) error(401);
  const id = Number(params.id);
  const db = getDb();
  if (!getStation(db, locals.user.id, id)) error(404, 'station not found');
  deleteStation(db, locals.user.id, id);
  return json({ ok: true });
};
