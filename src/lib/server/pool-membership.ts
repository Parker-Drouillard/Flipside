/**
 * Path-based shared-pool membership. The shared pool IS the `shared/` subtree:
 * an album is in the pool iff at least one of its tracks lives under shared/
 * (read from Navidrome's reported song.path — requires DefaultReportRealPath,
 * already required by shared-pool.ts). CD-badged iff a shared track of that
 * album has a source='cd' provenance row. Replaces the fragile artist|album
 * tag-string join that misfiled CDs into users' personal Library.
 */
import type { Db } from './db';
import { SubsonicClient, type SubsonicAlbum, type SubsonicSong } from './subsonic';
import { isSharedSong, storedFilePath } from './shared-pool';

const STALE_MS = 24 * 60 * 60 * 1000;

export interface Membership {
  sharedIds: Set<string>;
  cdIds: Set<string>;
  albumUploaders: Record<string, string[]>;
}

export interface RebuildResult {
  albums: number;
  shared: number;
  cd: number;
}

/** Admin-credentialed Subsonic client (sees the whole tree). Mirrors scan-queue.ts. */
export function adminSubsonic(): SubsonicClient {
  const { ND_ADMIN_USER, ND_ADMIN_PASS, NAVIDROME_URL } = process.env;
  if (!ND_ADMIN_USER || !ND_ADMIN_PASS) throw new Error('ND_ADMIN_USER and ND_ADMIN_PASS must be set');
  return new SubsonicClient(NAVIDROME_URL ?? 'http://localhost:4533', ND_ADMIN_USER, ND_ADMIN_PASS);
}

/** Walk every album, classify by track file path, and rewrite pool_album. */
export async function rebuildMembership(db: Db, client: SubsonicClient = adminSubsonic()): Promise<RebuildResult> {
  const albums: SubsonicAlbum[] = [];
  const PAGE = 500;
  for (let offset = 0; ; offset += PAGE) {
    const page = await client.getAlbumList('alphabeticalByName', PAGE, offset);
    albums.push(...page);
    if (page.length < PAGE) break;
  }

  const isCdPath = db.prepare("SELECT 1 FROM file_provenance WHERE file_path = ? AND source = 'cd' LIMIT 1");
  const uploaderOf = db.prepare('SELECT acting_username FROM file_provenance WHERE file_path = ? ORDER BY id DESC LIMIT 1');
  const rows: { id: string; isCd: number; uploaders: string[] }[] = [];
  for (const a of albums) {
    const full = await client.getAlbum(a.id);
    const shared = (full.song ?? []).filter((s: SubsonicSong) => isSharedSong(s));
    if (shared.length === 0) continue;
    // Compare against the MUSIC_ROOT-anchored path the ingest pipeline stores —
    // song.path is ND_MUSIC_ROOT-rooted, which differs when the two env vars do.
    const isCd = shared.some((s: SubsonicSong) => {
      const p = storedFilePath(s);
      return p != null && isCdPath.get(p);
    }) ? 1 : 0;
    const uploaders = [...new Set(shared.map((s: SubsonicSong) => {
      const p = storedFilePath(s);
      const r = p ? uploaderOf.get(p) as { acting_username: string } | undefined : undefined;
      return r?.acting_username;
    }).filter((u): u is string => !!u))].sort();
    rows.push({ id: a.id, isCd, uploaders });
  }

  // Guard against truncating a good index to nothing when Navidrome is mid-scan
  // or restarting (getAlbumList briefly returns no albums). Skipping the write
  // keeps the prior index until a real rebuild succeeds.
  const prevCount = (db.prepare('SELECT count(*) AS c FROM pool_album').get() as { c: number }).c;
  if (rows.length === 0 && prevCount > 0) {
    console.warn(
      `membership: rebuild found 0 shared albums vs prior ${prevCount} — skipping write (Navidrome may be scanning)`
    );
    return { albums: albums.length, shared: 0, cd: 0 };
  }

  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare('DELETE FROM pool_album').run();
    const ins = db.prepare('INSERT INTO pool_album (nd_album_id, is_cd, uploaders_json, refreshed_at) VALUES (?, ?, ?, ?)');
    for (const r of rows) ins.run(r.id, r.isCd, JSON.stringify(r.uploaders), now);
  })();

  return { albums: albums.length, shared: rows.length, cd: rows.filter((r) => r.isCd).length };
}

/** Read the index into id sets for the browse layer. */
export function getMembership(db: Db): Membership {
  const rows = db.prepare('SELECT nd_album_id, is_cd, uploaders_json FROM pool_album').all() as { nd_album_id: string; is_cd: number; uploaders_json: string | null }[];
  const sharedIds = new Set<string>();
  const cdIds = new Set<string>();
  const albumUploaders: Record<string, string[]> = {};
  for (const r of rows) {
    sharedIds.add(r.nd_album_id);
    if (r.is_cd) cdIds.add(r.nd_album_id);
    albumUploaders[r.nd_album_id] = JSON.parse(r.uploaders_json ?? '[]');
  }
  return { sharedIds, cdIds, albumUploaders };
}

let rebuilding = false;

/**
 * Non-blocking freshness guard for page loads: if the index is empty or older
 * than STALE_MS, kick off a background rebuild and return immediately. The
 * caller serves whatever is currently in pool_album (possibly empty on first
 * load after a fresh deploy; the next load — seconds later — has data).
 */
export function ensureMembershipFresh(db: Db): void {
  const row = db.prepare('SELECT count(*) AS c, max(refreshed_at) AS m FROM pool_album').get() as { c: number; m: string | null };
  const stale = row.c === 0 || !row.m || Date.now() - Date.parse(row.m) > STALE_MS;
  if (!stale || rebuilding) return;
  rebuilding = true;
  Promise.resolve()
    .then(() => rebuildMembership(db))
    .catch((e) => console.error('membership: background rebuild failed —', e))
    .finally(() => { rebuilding = false; });
}
