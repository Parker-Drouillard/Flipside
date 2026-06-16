/**
 * Shared-pool browsing without relying on Subsonic musicFolderId scoping (which
 * Navidrome 0.58 may not honour). Provenance (file_provenance under shared/) is
 * the authority on WHICH albums are in the pool; we match those against the
 * albums the user's Subsonic account can see to get cover art + playable ids.
 * The same data also yields the personal "Library" view: accessible − shared.
 */
import type { Db } from './db';
import type { SubsonicAlbum, SubsonicClient, SubsonicSong } from './subsonic';
import { listSharedContributions } from './shared-pool';
import { albumKey, dedupeAlbums, dedupeSongs } from '$lib/dedupe';
import { getMembership, ensureMembershipFresh } from './pool-membership';

// Re-export the shared albumKey so existing importers (and tests) of
// pool-browse keep working — the canonical implementation lives in $lib/dedupe.
export { albumKey };

export interface PartitionedAlbums {
  shared: SubsonicAlbum[];
  library: SubsonicAlbum[];
}

/** Split accessible albums into shared-pool vs the user's own library, by album id. */
export function partitionAlbums(albums: SubsonicAlbum[], sharedIds: Set<string>): PartitionedAlbums {
  const shared: SubsonicAlbum[] = [];
  const library: SubsonicAlbum[] = [];
  for (const a of albums) {
    if (sharedIds.has(a.id)) shared.push(a);
    else library.push(a);
  }
  return { shared, library };
}

/**
 * Every album the user's Subsonic account can see, A–Z. Paginated; capped so a
 * huge library can't run away (the cap is logged by callers if hit).
 */
export async function listAccessibleAlbums(client: SubsonicClient, max = 10000): Promise<SubsonicAlbum[]> {
  const PAGE = 500;
  const out: SubsonicAlbum[] = [];
  for (let offset = 0; offset < max; offset += PAGE) {
    const page = await client.getAlbumList('alphabeticalByName', PAGE, offset);
    out.push(...page);
    if (page.length < PAGE) break;
  }
  if (out.length >= max) console.warn(`pool-browse: hit album cap (${max}); some albums may be missing from the pool view`);
  return out;
}

export interface SharedAlbumsView {
  albums: SubsonicAlbum[];
  cdAlbumIds: string[];
  genres: string[];
  uploaders: string[];
  /** Navidrome album id -> sorted distinct contributor usernames. */
  albumUploaders: Record<string, string[]>;
}

export async function listSharedAlbums(db: Db, client: SubsonicClient): Promise<SharedAlbumsView> {
  ensureMembershipFresh(db);
  const membership = getMembership(db);
  const contributions = listSharedContributions(db);
  const { shared } = partitionAlbums(await listAccessibleAlbums(client), membership.sharedIds);
  const albums = dedupeAlbums(shared);
  const cdAlbumIds = albums.filter((a) => membership.cdIds.has(a.id)).map((a) => a.id);
  const genres = [...new Set(albums.map((a) => a.genre).filter((g): g is string => !!g))].sort();
  const albumUploaders = membership.albumUploaders;
  const uploaders = [...new Set(contributions.map((c) => c.acting_username))].sort();
  return { albums, cdAlbumIds, genres, uploaders, albumUploaders };
}

/** Flat playable track list for the whole pool (Play-all / Shuffle). */
export async function listSharedTracks(db: Db, client: SubsonicClient): Promise<SubsonicSong[]> {
  const { albums } = await listSharedAlbums(db, client);
  const out: SubsonicSong[] = [];
  for (const a of albums) {
    const full = await client.getAlbum(a.id);
    out.push(...(full.song ?? []));
  }
  return dedupeSongs(out);
}

export async function listLibraryAlbums(db: Db, client: SubsonicClient): Promise<SubsonicAlbum[]> {
  ensureMembershipFresh(db);
  const { library } = partitionAlbums(await listAccessibleAlbums(client), getMembership(db).sharedIds);
  return library;
}
