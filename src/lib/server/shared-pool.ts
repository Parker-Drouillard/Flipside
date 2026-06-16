import { copyFileSync, existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { join, normalize, dirname, basename, extname } from 'node:path';
import type { Db } from './db';
import { checkQuota, sanitizeSegment } from './uploads';
import { isQualityUpgrade } from '$lib/dedupe';
import type { SubsonicSong } from './subsonic';

function musicRoot(): string {
  return process.env.MUSIC_ROOT ?? '/music';
}

/** Resolve a path under a base, refusing escapes. */
function resolveUnder(base: string, relative: string): string {
  const full = normalize(join(base, relative));
  if (!full.startsWith(normalize(base) + '/')) throw new Error('invalid path');
  return full;
}

/** song.path is the ND-side ABSOLUTE path (requires Subsonic.DefaultReportRealPath=true
 *  on Navidrome — see docs/DEPLOY.md). Returns the path relative to the music tree root. */
function treeRelative(songPath: string | undefined): string {
  if (!songPath) throw new Error('track has no path — is Subsonic.DefaultReportRealPath enabled on Navidrome?');
  const ndRoot = normalize(process.env.ND_MUSIC_ROOT ?? process.env.MUSIC_ROOT ?? '/music');
  const norm = normalize(songPath);
  if (!norm.startsWith(ndRoot + '/')) throw new Error('track path is outside the music tree — is Subsonic.DefaultReportRealPath enabled on Navidrome?');
  return norm.slice(ndRoot.length + 1); // e.g. 'users/alice/Band/x.mp3' or 'shared/Band/x.mp3'
}

/** Returns true when a song's path lives under the `shared/` tree. */
export function isSharedSong(song: Pick<SubsonicSong, 'path'>): boolean {
  try {
    return treeRelative(song.path).startsWith('shared/');
  } catch {
    return false;
  }
}

/** The MUSIC_ROOT-anchored absolute path the ingest pipeline stores for this
 *  song, or null if it isn't under the music tree. Bridges Navidrome's
 *  ND_MUSIC_ROOT-rooted `song.path` to the MUSIC_ROOT-rooted `file_path` in
 *  `file_provenance`, so the two can be compared even when the roots differ. */
export function storedFilePath(song: Pick<SubsonicSong, 'path'>): string | null {
  try {
    return normalize(join(musicRoot(), treeRelative(song.path)));
  } catch {
    return null;
  }
}

/** An existing pool copy that an incoming track matches, with the bits needed to
 *  rank quality (suffix derived from the file extension). */
export interface SharedDuplicate {
  path: string;
  sizeBytes: number;
  suffix: string;
}

export function findSharedDuplicate(
  db: Db,
  identity: { mbid: string | null; artist: string | null; title: string | null; album: string | null }
): SharedDuplicate | null {
  // The MBID branch is scoped to the SAME album on purpose: a MusicBrainz
  // recording id is shared across releases (a studio LP, a "best of", a deluxe
  // reissue all carry the same recording), so a global MBID match would let a
  // compilation already in the pool silently block a freshly-ripped studio album.
  const rows = db
    .prepare(
      `SELECT file_path, size_bytes FROM file_provenance
       WHERE action IN ('upload','share') AND file_path LIKE ?
       AND (
         (mbid IS NOT NULL AND mbid = ? AND lower(coalesce(album,'')) = lower(coalesce(?,'')))
         OR (lower(coalesce(artist,'')) = lower(coalesce(?,'')) AND lower(coalesce(title,'')) = lower(coalesce(?,''))
             AND lower(coalesce(album,'')) = lower(coalesce(?,'')) AND ? IS NOT NULL AND ? IS NOT NULL)
       )
       ORDER BY id DESC`
    )
    .all(
      join(musicRoot(), 'shared') + '/%',
      identity.mbid, identity.album,
      identity.artist, identity.title, identity.album, identity.artist, identity.title
    ) as { file_path: string; size_bytes: number }[];
  for (const r of rows)
    if (existsSync(r.file_path))
      return { path: r.file_path, sizeBytes: r.size_bytes, suffix: extname(r.file_path).slice(1).toLowerCase() };
  return null;
}

interface UserRow { id: number; username: string; role: 'admin' | 'member'; library_path: string | null; }

function getUser(db: Db, userId: number): UserRow {
  const u = db.prepare('SELECT id, username, role, library_path FROM users WHERE id = ?').get(userId) as UserRow;
  if (!u?.library_path) throw new Error('user has no personal library');
  return u;
}

function copyWithProvenance(
  db: Db, user: UserRow, src: string, destPath: string,
  action: 'share' | 'claim', song: SubsonicSong
): void {
  const size = statSync(src).size;
  checkQuota(db, user.id, size);
  mkdirSync(dirname(destPath), { recursive: true });
  copyFileSync(src, destPath);
  try {
    db.transaction(() => {
      db.prepare(
        `INSERT INTO file_provenance (file_path, mbid, artist, title, album, action, acting_username, source_path, size_bytes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(destPath, song.musicBrainzId ?? null, song.artist ?? null, song.title ?? null, song.album ?? null,
            action, user.username, src, size);
      const r = db.prepare(
        'UPDATE users SET used_bytes = used_bytes + ? WHERE id = ? AND used_bytes + ? <= quota_bytes'
      ).run(size, user.id, size);
      if (r.changes !== 1) throw new Error('quota exceeded');
    })();
  } catch (e) {
    try { unlinkSync(destPath); } catch { /* best-effort cleanup */ }
    throw e;
  }
}

/**
 * Share any track the user can read into the shared pool.
 *
 * Source: ANY path within the music tree. Authorization is established
 * upstream — the route resolves the song via the user's OWN paired Subsonic
 * credentials (subsonicFor(locals.user).getSong); if they can resolve it they
 * can read it. The owner's whole collection lives in the MAIN library at the
 * music-tree root, so we no longer require a `users/<me>/` prefix.
 *
 * If the source is already under `shared/` this is a no-op: we return the
 * existing path with duplicate:true and record NO provenance (sharing a shared
 * song shouldn't pollute provenance — keep it meaningful).
 *
 * Destination layout: `shared/<Artist>/<Album>/<basename>` where Artist/Album
 * are derived from the SONG METADATA via sanitizeSegment (same rule uploads.ts
 * uses) and the filename is the source path's basename. This is consistent for
 * BOTH personal-library and main-library sources — metadata-derived dest is
 * cleaner than mirroring the source's (possibly-different-depth) folders.
 */
export function shareTrack(db: Db, userId: number, song: SubsonicSong): { path: string; duplicate: boolean } {
  const user = getUser(db, userId);
  const rel = treeRelative(song.path); // throws if missing / outside the music tree (traversal guard)

  // Sharing a song that already lives in the pool is a no-op: no copy, no
  // charge, no provenance. The path is the source itself.
  if (rel.startsWith('shared/')) {
    return { path: resolveUnder(join(musicRoot(), 'shared'), rel.slice('shared/'.length)), duplicate: true };
  }

  // Defense-in-depth source allowlist — independent of how the caller resolved
  // the song: members may only share from their own folder (claimed/uploaded
  // files) or the pool; admins (whose paired ND account legitimately reads every
  // library) may share from anywhere in the tree. Never trust the upstream
  // Subsonic lookup alone as the authorization decision.
  if (user.role !== 'admin' && !rel.startsWith(`users/${user.username}/`)) {
    throw new Error('you can only share songs from your own library');
  }

  // Source resolves under the music tree (traversal guard inside resolveUnder).
  const src = resolveUnder(musicRoot(), rel);

  // Delegate the dedup + copy + provenance to the shared local-file core.
  return shareLocalFile(db, userId, {
    localPath: src,
    artist: song.artist ?? null, title: song.title ?? null,
    album: song.album ?? null, mbid: song.musicBrainzId ?? null
  });
}

/**
 * Best-effort share of a LOCAL file (already on disk, anywhere in the music
 * tree) into the shared pool. This is the shared core that both `shareTrack`
 * (which resolves a song via the ND-side path) and the continuous auto-share
 * hooks (upload finalize / claim) delegate to.
 *
 * ALWAYS routes through `findSharedDuplicate` first, so it never double-copies a
 * song already present in the pool: on a hit it records a zero-byte 'share'
 * provenance attempt (matching `shareTrack`'s historical behavior) and returns
 * the existing path with duplicate:true. On a miss it copies into
 * `shared/<Artist>/<Album>/<basename>` and charges the user's quota
 * (`copyWithProvenance`).
 *
 * If `localPath` is itself already under `shared/`, this is a no-op duplicate
 * with NO provenance — sharing a shared song shouldn't pollute provenance.
 */
export function shareLocalFile(
  db: Db,
  userId: number,
  file: { localPath: string; artist: string | null; title: string | null; album: string | null; mbid: string | null }
): { path: string; duplicate: boolean } {
  const user = getUser(db, userId);
  const src = file.localPath;

  // A file already living in the pool is a no-op: no copy, no charge, no provenance.
  if (normalize(src).startsWith(normalize(join(musicRoot(), 'shared')) + '/')) {
    return { path: src, duplicate: true };
  }

  // Synthesize the minimal SubsonicSong shape copyWithProvenance/findSharedDuplicate need.
  const song = {
    title: file.title ?? '', artist: file.artist ?? undefined, album: file.album ?? undefined,
    musicBrainzId: file.mbid ?? undefined
  } as unknown as SubsonicSong;

  const existing = findSharedDuplicate(db, {
    mbid: file.mbid, artist: file.artist, title: file.title, album: file.album
  });
  if (existing) {
    // A higher-fidelity copy is added ALONGSIDE the existing one (fall through to
    // copy below); the browse/display layer hides the lower-quality copy without
    // touching files on disk. Equal-or-lower quality is a no-op duplicate.
    const incoming = { suffix: extname(src).slice(1).toLowerCase(), size: existsSync(src) ? statSync(src).size : 0 };
    if (!isQualityUpgrade(incoming, { suffix: existing.suffix, size: existing.sizeBytes })) {
      if (existsSync(src)) {
        db.prepare(
          `INSERT INTO file_provenance (file_path, mbid, artist, title, album, action, acting_username, source_path, size_bytes)
           VALUES (?, ?, ?, ?, ?, 'share', ?, ?, 0)`
        ).run(existing.path, file.mbid, file.artist, file.title, file.album, user.username, src);
      }
      return { path: existing.path, duplicate: true };
    }
  }

  const artistDir = sanitizeSegment(file.artist ?? 'Unknown Artist');
  const albumDir = sanitizeSegment(file.album ?? 'Unknown Album');
  const dest = resolveUnder(join(musicRoot(), 'shared'), join(artistDir, albumDir, basename(src)));
  copyWithProvenance(db, user, src, dest, 'share', song);
  return { path: dest, duplicate: false };
}

// ── Shared-pool browsing ──────────────────────────────────────────────────────

export interface SharedContribution {
  file_path: string;
  artist: string | null;
  title: string | null;
  album: string | null;
  acting_username: string;
  created_at: string;
  source: string;
}

/**
 * Returns newest-first provenance rows for the shared pool:
 * - action IN ('upload','share')
 * - file_path under MUSIC_ROOT/shared/
 * - deduped by file_path keeping the newest row
 * - only rows whose file still exists on disk
 */
export function listSharedContributions(db: Db): SharedContribution[] {
  const sharedPrefix = join(musicRoot(), 'shared') + '/';
  // Use a CTE to grab newest row per file_path
  const rows = db
    .prepare(
      `SELECT file_path, artist, title, album, acting_username, created_at, COALESCE(source,'web') AS source
       FROM file_provenance
       WHERE action IN ('upload','share') AND file_path LIKE ?
       GROUP BY file_path
       HAVING id = MAX(id)
       ORDER BY created_at DESC`
    )
    .all(sharedPrefix + '%') as SharedContribution[];
  return rows.filter((r) => existsSync(r.file_path));
}

/** Shared → personal. */
export function claimTrack(db: Db, userId: number, song: SubsonicSong): { path: string } {
  const user = getUser(db, userId);
  const rel = treeRelative(song.path);
  if (!rel.startsWith('shared/')) throw new Error('this track is not in the shared pool');
  const inner = rel.slice('shared/'.length);
  const src = resolveUnder(join(musicRoot(), 'shared'), inner);
  const dest = resolveUnder(user.library_path!, inner);
  if (existsSync(dest)) throw new Error('already in your library');
  copyWithProvenance(db, user, src, dest, 'claim', song);

  // Continuous auto-share: if the claimer keeps their whole library in the pool,
  // surface this newly-claimed song as their contribution too. The source is
  // already under shared/, so findSharedDuplicate short-circuits to a no-op —
  // this is effectively a guard for future-proofing. Best-effort: never fail a
  // successful claim because of a share hiccup.
  if (userHasAutoShare(db, userId)) {
    try {
      shareLocalFile(db, userId, {
        localPath: dest,
        artist: song.artist ?? null, title: song.title ?? null,
        album: song.album ?? null, mbid: song.musicBrainzId ?? null
      });
    } catch (e) {
      console.error(`pool.auto-share[claim ${user.username}]: failed`, e);
    }
  }
  return { path: dest };
}

/** True when the user has the continuous "share my entire library" toggle on. */
export function userHasAutoShare(db: Db, userId: number): boolean {
  const row = db.prepare('SELECT share_library_auto FROM users WHERE id = ?').get(userId) as { share_library_auto: number } | undefined;
  return row?.share_library_auto === 1;
}
