/**
 * "Made-for-You Mixes" — auto-generated home-page mixes built from the caller's
 * OWN listening, never from anyone else's. Each mix is a light descriptor (title,
 * subtitle, a few cover ids for the collage, and the album ids to play); the
 * actual track list is materialised on tap via POST /api/mixes/tracks.
 *
 * play_events stores album NAMES, not ids (see plays.ts), so history is only used
 * to seed/filter — top genres, and "have I heard this album name" — never to
 * resolve playable ids. Those come from the Subsonic album objects, which carry
 * real `id`/`coverArt`. Everything here is best-effort: a failed Subsonic call
 * drops one mix, it never throws.
 */
import type { Db } from './db';
import type { SubsonicAlbum, SubsonicSong } from './subsonic';
import { dedupeAlbums, dedupeSongs } from '../dedupe';

export interface Mix {
  id: string;
  title: string;
  subtitle: string;
  /** Albums to play when the mix is tapped (resolved to songs server-side). */
  albumIds: string[];
  /** Cover ids for the collage (≤4). */
  coverArtIds: string[];
}

/** The narrow Subsonic surface buildMixes needs — lets tests pass a fake. */
export interface MixClient {
  getAlbumsByGenre(genre: string, size?: number): Promise<SubsonicAlbum[]>;
  getStarred2(): Promise<{ album?: SubsonicAlbum[] }>;
}

const norm = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase();

const PLAY_ALBUMS = 6; // albums fed into a mix queue
const COVERS = 4; // collage tiles

function coverIdsFrom(albums: SubsonicAlbum[]): string[] {
  const ids: string[] = [];
  for (const a of albums) {
    const c = a.coverArt ?? a.id;
    if (c) ids.push(c);
    if (ids.length >= COVERS) break;
  }
  return ids;
}

const albumIdsFrom = (albums: SubsonicAlbum[]): string[] => albums.slice(0, PLAY_ALBUMS).map((a) => a.id);

/** Max albums fed into one materialised mix queue (also caps the API input). */
export const MIX_MAX_ALBUMS = PLAY_ALBUMS;

/**
 * Flatten a set of resolved albums into the playable track list for a mix:
 * concat their songs, collapse duplicates, cap the queue length. Order is
 * preserved — the player shuffles on play (playQueueShuffled).
 */
export function collectMixTracks(
  albums: ReadonlyArray<Pick<SubsonicAlbum, 'song'> | null | undefined>,
  cap = 60
): SubsonicSong[] {
  const songs = albums.flatMap((a) => a?.song ?? []);
  return dedupeSongs(songs).slice(0, cap);
}

/** Distinct (lowercased) album names this user has ever played. */
export function heardAlbumNames(db: Db, userId: number): Set<string> {
  const rows = db
    .prepare(`SELECT DISTINCT album FROM play_events WHERE user_id = ? AND album IS NOT NULL`)
    .all(userId) as { album: string }[];
  return new Set(rows.map((r) => norm(r.album)));
}

/** The user's most-played genres in the last 90 days. */
export function topGenres(db: Db, userId: number, limit = 3): string[] {
  const rows = db
    .prepare(
      `SELECT genre, COUNT(*) AS n FROM play_events
        WHERE user_id = ? AND genre IS NOT NULL AND genre <> ''
          AND played_at > datetime('now', '-90 days')
        GROUP BY genre ORDER BY n DESC, genre ASC LIMIT ?`
    )
    .all(userId, limit) as { genre: string }[];
  return rows.map((r) => r.genre);
}

/** Album names played within the recent window (used to exclude from Rediscover). */
function recentlyPlayedNames(db: Db, userId: number, days = 21): Set<string> {
  const rows = db
    .prepare(
      `SELECT DISTINCT album FROM play_events
        WHERE user_id = ? AND album IS NOT NULL AND played_at > datetime('now', ?)`
    )
    .all(userId, `-${days} days`) as { album: string }[];
  return new Set(rows.map((r) => norm(r.album)));
}

/**
 * Build up to ~5 mixes for the user. `newest` is the already-fetched newest album
 * list from the page load (reused so "Fresh" costs no extra Subsonic call).
 */
export async function buildMixes(
  db: Db,
  client: MixClient,
  userId: number,
  newest: SubsonicAlbum[]
): Promise<Mix[]> {
  const mixes: Mix[] = [];
  const heard = heardAlbumNames(db, userId);
  const recent = recentlyPlayedNames(db, userId);

  // Daily Mix per top genre.
  for (const genre of topGenres(db, userId, 3)) {
    try {
      const albums = dedupeAlbums(await client.getAlbumsByGenre(genre, 30));
      if (albums.length >= 2) {
        mixes.push({
          id: `genre:${genre}`,
          title: `${genre} Mix`,
          subtitle: 'From your top genres',
          albumIds: albumIdsFrom(albums),
          coverArtIds: coverIdsFrom(albums)
        });
      }
    } catch {
      /* one genre failing must not sink the row */
    }
  }

  // Rediscover: starred albums you haven't returned to recently.
  try {
    const starred = dedupeAlbums((await client.getStarred2()).album ?? []);
    const rediscover = starred.filter((a) => !recent.has(norm(a.name)));
    if (rediscover.length >= 2) {
      mixes.push({
        id: 'rediscover',
        title: 'Rediscover',
        subtitle: "Favourites you haven't played lately",
        albumIds: albumIdsFrom(rediscover),
        coverArtIds: coverIdsFrom(rediscover)
      });
    }
  } catch {
    /* no starred / call failed — skip */
  }

  // Fresh in the library: newest albums you haven't heard (no contributor names).
  const fresh = dedupeAlbums(newest).filter((a) => !heard.has(norm(a.name)));
  if (fresh.length >= 2) {
    mixes.push({
      id: 'fresh',
      title: 'Fresh in the library',
      subtitle: "New arrivals you haven't played",
      albumIds: albumIdsFrom(fresh),
      coverArtIds: coverIdsFrom(fresh)
    });
  }

  // New users with no history: seed one mix from newest so the row is never empty.
  if (mixes.length === 0) {
    const seed = dedupeAlbums(newest);
    if (seed.length >= 2) {
      mixes.push({
        id: 'fresh',
        title: 'Fresh in the library',
        subtitle: 'New arrivals',
        albumIds: albumIdsFrom(seed),
        coverArtIds: coverIdsFrom(seed)
      });
    }
  }

  return mixes;
}
