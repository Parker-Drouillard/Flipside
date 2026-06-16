/**
 * Album-cover backfill for the shared pool.
 *
 * Finds shared albums that have NO cover image on disk and fetches one from a
 * free source, writing `cover.jpg` into the album folder. This is
 * NON-DESTRUCTIVE: we never touch the audio files, and Navidrome picks up a
 * folder `cover.jpg` on its next scan.
 *
 * Source priority:
 *   1. Cover Art Archive (free, no key) via MusicBrainz release-group lookup.
 *   2. Last.fm `album.getInfo` (only when LASTFM_API_KEY is set) as a fallback.
 *
 * The `artwork_fetch` table (migration v8) records the outcome per albumKey so
 * we don't re-hammer the network for albums we've already tried.
 */
import { existsSync, readdirSync, mkdirSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, normalize, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Db } from './db';
import { albumKey } from '$lib/dedupe';
import { listSharedContributions } from './shared-pool';

/** Injectable fetch so the network layer is unit-testable. */
export type FetchLike = typeof fetch;

const MB_USER_AGENT = 'Flipside/0.1 (self-hosted Navidrome companion)';
/** MusicBrainz asks for max ~1 req/sec from anonymous clients. */
const MB_RATE_MS = 1100;

function musicRoot(): string {
  return process.env.MUSIC_ROOT ?? '/music';
}

/** Existing cover filenames we treat as "already has art" (case-insensitive). */
const COVER_NAMES = ['cover.jpg', 'cover.jpeg', 'cover.png', 'folder.jpg', 'front.jpg'];

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** True when the album folder already contains a recognised cover image. */
function folderHasCover(albumDir: string): boolean {
  let entries: string[];
  try {
    entries = readdirSync(albumDir);
  } catch {
    return false; // missing folder → nothing to back fill against
  }
  const lower = new Set(entries.map((e) => e.toLowerCase()));
  return COVER_NAMES.some((n) => lower.has(n));
}

// ── Cover lookup ─────────────────────────────────────────────────────────────

interface CaaResult {
  bytes: Buffer;
  source: string;
}

/** Download a URL and return its bytes, or null on any non-2xx / error. */
async function download(fetchFn: FetchLike, url: string, headers?: Record<string, string>): Promise<Buffer | null> {
  try {
    const res = await fetchFn(url, headers ? { headers } : undefined);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}

/** Try Cover Art Archive front image for a release-group (then release) id. */
async function fetchFromCaa(fetchFn: FetchLike, mbid: string): Promise<Buffer | null> {
  // CAA serves the front image and 302-redirects to the actual asset; global
  // fetch follows redirects by default.
  const rg = await download(fetchFn, `https://coverartarchive.org/release-group/${mbid}/front`);
  if (rg) return rg;
  return download(fetchFn, `https://coverartarchive.org/release/${mbid}/front`);
}

/** Resolve a release-group MBID from artist+album via the MusicBrainz API. */
async function resolveReleaseGroup(fetchFn: FetchLike, artist: string, album: string): Promise<string | null> {
  const query = `releasegroup:"${album}" AND artist:"${artist}"`;
  const url = `https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(query)}&fmt=json&limit=1`;
  try {
    const res = await fetchFn(url, { headers: { 'User-Agent': MB_USER_AGENT } });
    if (!res.ok) return null;
    const body: any = await res.json();
    return body?.['release-groups']?.[0]?.id ?? null;
  } catch {
    return null;
  }
}

/** Last.fm fallback: take the largest image from album.getInfo and download it. */
async function fetchFromLastfm(fetchFn: FetchLike, artist: string, album: string): Promise<Buffer | null> {
  const key = process.env.LASTFM_API_KEY;
  if (!key) return null;
  const url =
    `http://ws.audioscrobbler.com/2.0/?method=album.getinfo&api_key=${encodeURIComponent(key)}` +
    `&artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(album)}&format=json`;
  try {
    const res = await fetchFn(url);
    if (!res.ok) return null;
    const body: any = await res.json();
    const images: Array<{ '#text': string; size: string }> = body?.album?.image ?? [];
    // Images are ordered small→extralarge; take the last with a non-empty URL.
    const best = [...images].reverse().find((i) => i['#text']);
    if (!best) return null;
    return download(fetchFn, best['#text']);
  } catch {
    return null;
  }
}

/**
 * Look up a cover for one album. Returns the image bytes + which source
 * succeeded, or null when every source missed.
 *
 * Network layer is injectable via `fetchFn` for unit tests.
 */
export async function lookupCover(
  { artist, album, mbid }: { artist: string; album: string; mbid?: string | null },
  fetchFn: FetchLike = fetch
): Promise<CaaResult | null> {
  // 1. Direct CAA when we already have a MusicBrainz id.
  if (mbid) {
    const direct = await fetchFromCaa(fetchFn, mbid);
    if (direct) return { bytes: direct, source: 'coverartarchive' };
  }

  // 2. Resolve a release-group via MusicBrainz, then CAA.
  if (artist && album) {
    const rgId = await resolveReleaseGroup(fetchFn, artist, album);
    if (rgId) {
      const fromCaa = await fetchFromCaa(fetchFn, rgId);
      if (fromCaa) return { bytes: fromCaa, source: 'coverartarchive' };
    }
  }

  // 3. Last.fm fallback (only when a key is configured).
  const fromLastfm = await fetchFromLastfm(fetchFn, artist, album);
  if (fromLastfm) return { bytes: fromLastfm, source: 'lastfm' };

  return null;
}

// ── Disk write ───────────────────────────────────────────────────────────────

/**
 * Write `cover.jpg` into `albumDir` atomically (temp file + rename). Refuses to
 * write outside MUSIC_ROOT.
 */
export function saveCoverForAlbum(albumDir: string, bytes: Buffer): void {
  const root = normalize(musicRoot());
  const dir = normalize(albumDir);
  if (dir !== root && !dir.startsWith(root + '/')) {
    throw new Error('refusing to write cover outside MUSIC_ROOT');
  }
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, 'cover.jpg');
  const tmp = join(dir, `.cover-${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, bytes);
    renameSync(tmp, dest); // atomic on the same filesystem
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* best-effort cleanup */ }
    throw e;
  }
}

// ── artwork_fetch bookkeeping ────────────────────────────────────────────────

export type ArtworkStatus = 'ok' | 'notfound' | 'pending';

/** Upsert the outcome for an albumKey into artwork_fetch. */
export function recordArtwork(db: Db, key: string, source: string | null, status: ArtworkStatus): void {
  db.prepare(
    `INSERT INTO artwork_fetch (album_key, source, status, fetched_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(album_key) DO UPDATE SET source = excluded.source, status = excluded.status, fetched_at = excluded.fetched_at`
  ).run(key, source, status);
}

/** True when this albumKey was already resolved (ok) or definitively missed (notfound). */
export function artworkAlreadyTried(db: Db, key: string): boolean {
  const row = db
    .prepare(`SELECT status FROM artwork_fetch WHERE album_key = ?`)
    .get(key) as { status: string } | undefined;
  return row?.status === 'ok' || row?.status === 'notfound';
}

// ── Missing-art discovery ────────────────────────────────────────────────────

export interface MissingArtAlbum {
  albumKey: string;
  artist: string;
  album: string;
  mbid: string | null;
  albumDir: string;
}

/**
 * Group shared contributions by albumKey and return those whose on-disk album
 * folder has no cover image AND that aren't already recorded ok/notfound in
 * artwork_fetch.
 */
export function findAlbumsMissingArt(db: Db): MissingArtAlbum[] {
  const contributions = listSharedContributions(db);
  const byKey = new Map<string, MissingArtAlbum>();

  for (const c of contributions) {
    const artist = c.artist ?? '';
    const album = c.album ?? '';
    if (!artist || !album) continue; // can't look up without both
    const key = albumKey(artist, album);
    if (byKey.has(key)) continue; // first folder wins as the write target
    byKey.set(key, { albumKey: key, artist, album, mbid: null, albumDir: dirname(c.file_path) });
  }

  const result: MissingArtAlbum[] = [];
  for (const entry of byKey.values()) {
    if (artworkAlreadyTried(db, entry.albumKey)) continue;
    if (folderHasCover(entry.albumDir)) continue;
    result.push(entry);
  }
  return result;
}

// ── The job ──────────────────────────────────────────────────────────────────

export interface FetchCoversResult {
  found: number;
  notfound: number;
  failed: number;
}

export interface FetchCoversOpts {
  /** Injectable fetch for tests. */
  fetchFn?: FetchLike;
  /** Per-album MusicBrainz/network throttle in ms (default ~1s for MB politeness). */
  throttleMs?: number;
}

/**
 * For every shared album missing art: look up a cover, save it on success and
 * record the outcome. Throttles network calls between albums.
 */
export async function fetchMissingCovers(db: Db, opts: FetchCoversOpts = {}): Promise<FetchCoversResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const throttleMs = opts.throttleMs ?? MB_RATE_MS;
  const albums = findAlbumsMissingArt(db);

  let found = 0, notfound = 0, failed = 0;
  for (let i = 0; i < albums.length; i++) {
    const a = albums[i];
    try {
      const cover = await lookupCover({ artist: a.artist, album: a.album, mbid: a.mbid }, fetchFn);
      if (cover) {
        saveCoverForAlbum(a.albumDir, cover.bytes);
        recordArtwork(db, a.albumKey, cover.source, 'ok');
        found++;
      } else {
        recordArtwork(db, a.albumKey, null, 'notfound');
        notfound++;
      }
    } catch (e) {
      // Disk/DB error — leave it un-recorded so a later run retries.
      console.error(`artwork-fetch: failed for ${a.artist} — ${a.album}:`, (e as any)?.message ?? e);
      failed++;
    }
    // Throttle between albums to respect MusicBrainz rate limits.
    if (i < albums.length - 1 && throttleMs > 0) await sleep(throttleMs);
  }

  return { found, notfound, failed };
}
