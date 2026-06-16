import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from './db';
import { shareTrack, claimTrack, findSharedDuplicate, isSharedSong, listSharedContributions, shareLocalFile } from './shared-pool';

let db: Db;
let root: string;

// song.path is the ND-side ABSOLUTE path (ND_MUSIC_ROOT + tree-relative path)
const song = (over: any = {}) => ({
  id: 's1', title: 'Song', artist: 'Band', album: 'Hits',
  path: join(root, 'users', 'u', 'Band', 'Hits', '01 - Song.mp3'),
  musicBrainzId: undefined, ...over
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pool-'));
  process.env.MUSIC_ROOT = root;
  process.env.ND_MUSIC_ROOT = root;
  db = openDb(':memory:');
  db.prepare(
    `INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc, quota_bytes, library_path)
     VALUES ('u','h','member','u','e', 1000000, ?)`
  ).run(join(root, 'users', 'u'));
  mkdirSync(join(root, 'users', 'u', 'Band', 'Hits'), { recursive: true });
  mkdirSync(join(root, 'shared'), { recursive: true });
  writeFileSync(join(root, 'users', 'u', 'Band', 'Hits', '01 - Song.mp3'), Buffer.alloc(500, 1));
  return () => {
    rmSync(root, { recursive: true, force: true });
    delete process.env.ND_MUSIC_ROOT;
  };
});

describe('shareTrack', () => {
  it('copies a personal file into shared with provenance and quota charge', () => {
    const r = shareTrack(db, 1, song());
    expect(r.duplicate).toBe(false);
    expect(existsSync(r.path)).toBe(true);
    // CHANGED (feat/bulk-sharing): destination is now metadata-derived
    // (shared/<Artist>/<Album>/<basename>) for ALL shares, not path-mirrored.
    expect(r.path).toBe(join(root, 'shared', 'Band', 'Hits', '01 - Song.mp3'));
    const prov = db.prepare("SELECT * FROM file_provenance WHERE action='share'").get() as any;
    expect(prov.acting_username).toBe('u');
    expect((db.prepare('SELECT used_bytes FROM users').get() as any).used_bytes).toBe(500);
  });

  it('dedupes on identity: second share of the same song is a no-op pointing at the existing copy', () => {
    const r1 = shareTrack(db, 1, song());
    const r2 = shareTrack(db, 1, song({ id: 's1-other-copy' }));
    expect(r2.duplicate).toBe(true);
    expect(r2.path).toBe(r1.path);
    // no double quota charge, but the attempt IS recorded in provenance
    expect((db.prepare('SELECT used_bytes FROM users').get() as any).used_bytes).toBe(500);
    expect((db.prepare("SELECT COUNT(*) c FROM file_provenance WHERE action='share'").get() as any).c).toBe(2);
  });

  it('enforces quota', () => {
    db.prepare('UPDATE users SET quota_bytes = 100').run();
    expect(() => shareTrack(db, 1, song())).toThrow(/quota/i);
  });

  it('refuses path traversal even with a music-tree prefix', () => {
    // normalize collapses the traversal; the result escapes the music tree.
    const traversalPath = join(root, 'users', 'u', '..', '..', '..', 'etc', 'passwd');
    expect(() => shareTrack(db, 1, song({ path: traversalPath })))
      .toThrow(/invalid path|outside the music tree/);
  });

  it('rejects a track with no path', () => {
    expect(() => shareTrack(db, 1, song({ path: undefined })))
      .toThrow(/no path|Subsonic\.DefaultReportRealPath/);
  });

  it('rejects a path outside the music tree', () => {
    expect(() => shareTrack(db, 1, song({ path: '/etc/passwd' })))
      .toThrow(/outside the music tree|Subsonic\.DefaultReportRealPath/);
  });

  // ── feat/bulk-sharing: share from any library ────────────────────────────
  it('shares a track from the MAIN library (music-tree root, not under users/<me>/)', () => {
    db.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run(); // main-library sharing is admin-scope per the allowlist

    // The owner's collection lives at the music-tree root, e.g. <root>/Library/...
    mkdirSync(join(root, 'Library', 'Band', 'Hits'), { recursive: true });
    writeFileSync(join(root, 'Library', 'Band', 'Hits', '03 - Main.mp3'), Buffer.alloc(400, 7));
    const r = shareTrack(db, 1, song({
      id: 'main1', title: 'Main', artist: 'Band', album: 'Hits',
      path: join(root, 'Library', 'Band', 'Hits', '03 - Main.mp3')
    }));
    expect(r.duplicate).toBe(false);
    expect(existsSync(r.path)).toBe(true);
    // Destination derives Artist/Album from metadata, filename from source basename.
    expect(r.path).toBe(join(root, 'shared', 'Band', 'Hits', '03 - Main.mp3'));
    expect((db.prepare('SELECT used_bytes FROM users').get() as any).used_bytes).toBe(400);
  });

  it('sharing a song already in the shared pool is a no-copy, no-charge duplicate with NO provenance', () => {
    const sharedAbsolute = join(root, 'shared', 'Some', 'Album', '01 - Already.mp3');
    putInShared('Some/Album/01 - Already.mp3');
    const r = shareTrack(db, 1, song({ path: sharedAbsolute, title: 'Already', album: 'Album' }));
    expect(r.duplicate).toBe(true);
    expect(r.path).toBe(sharedAbsolute);
    // no quota charge and no provenance row recorded for the no-op
    expect((db.prepare('SELECT used_bytes FROM users').get() as any).used_bytes).toBe(0);
    expect((db.prepare("SELECT COUNT(*) c FROM file_provenance").get() as any).c).toBe(0);
  });

  it('derives a safe destination from nasty artist/album metadata', () => {
    db.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run(); // main-library sharing is admin-scope per the allowlist

    mkdirSync(join(root, 'Library'), { recursive: true });
    writeFileSync(join(root, 'Library', 'weird.mp3'), Buffer.alloc(300, 9));
    const r = shareTrack(db, 1, song({
      id: 'nasty', title: 'X', artist: 'AC/DC: ../etc', album: '..\\Greatest/Hits',
      path: join(root, 'Library', 'weird.mp3')
    }));
    expect(r.duplicate).toBe(false);
    expect(existsSync(r.path)).toBe(true);
    // sanitizeSegment strips slashes/dots so the dest stays inside shared/.
    expect(r.path.startsWith(join(root, 'shared') + '/')).toBe(true);
    expect(r.path).toBe(join(root, 'shared', 'AC_DC_ __etc', '__Greatest_Hits', 'weird.mp3'));
  });
});

// Helper: put a file directly in shared (bypasses personal library)
function putInShared(relPath: string, content = Buffer.alloc(500, 2)) {
  const fullPath = join(root, 'shared', relPath);
  mkdirSync(join(root, 'shared', relPath.split('/').slice(0, -1).join('/')), { recursive: true });
  writeFileSync(fullPath, content);
}

describe('shareTrack source allowlist (defense-in-depth)', () => {
  it('blocks a member from sharing outside their own folder even when the song resolves', () => {
    mkdirSync(join(root, 'Main', 'Hits'), { recursive: true });
    writeFileSync(join(root, 'Main', 'Hits', 'x.mp3'), Buffer.alloc(100, 1));
    expect(() =>
      shareTrack(db, 1, song({ id: 'm1', path: join(root, 'Main', 'Hits', 'x.mp3') }))
    ).toThrow(/only share songs from your own library/);
  });

  it('allows an admin to share from the main library', () => {
    db.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    mkdirSync(join(root, 'Main', 'Hits'), { recursive: true });
    writeFileSync(join(root, 'Main', 'Hits', 'x.mp3'), Buffer.alloc(100, 1));
    const r = shareTrack(db, 1, song({ id: 'm1', title: 'MainSong', artist: 'MainArtist', album: 'Hits', path: join(root, 'Main', 'Hits', 'x.mp3') }));
    expect(r.duplicate).toBe(false);
    expect(existsSync(r.path)).toBe(true);
  });
});

describe('shareLocalFile', () => {
  const local = (over: any = {}) => ({
    localPath: join(root, 'users', 'u', 'Band', 'Hits', '01 - Song.mp3'),
    artist: 'Band', title: 'Song', album: 'Hits', mbid: null, ...over
  });

  it('copies a local file into shared with provenance and quota charge', () => {
    const r = shareLocalFile(db, 1, local());
    expect(r.duplicate).toBe(false);
    expect(existsSync(r.path)).toBe(true);
    expect(r.path).toBe(join(root, 'shared', 'Band', 'Hits', '01 - Song.mp3'));
    const prov = db.prepare("SELECT * FROM file_provenance WHERE action='share'").get() as any;
    expect(prov.acting_username).toBe('u');
    expect((db.prepare('SELECT used_bytes FROM users').get() as any).used_bytes).toBe(500);
  });

  it('short-circuits on dedup: a second share is a no-op pointing at the existing copy', () => {
    const r1 = shareLocalFile(db, 1, local());
    // A different local source file but the same identity → dedup hit, no extra copy/charge.
    writeFileSync(join(root, 'users', 'u', 'Band', 'Hits', 'copy.mp3'), Buffer.alloc(999, 5));
    const r2 = shareLocalFile(db, 1, local({ localPath: join(root, 'users', 'u', 'Band', 'Hits', 'copy.mp3') }));
    expect(r2.duplicate).toBe(true);
    expect(r2.path).toBe(r1.path);
    expect((db.prepare('SELECT used_bytes FROM users').get() as any).used_bytes).toBe(500);
    // dedup hit still records a zero-byte provenance attempt
    expect((db.prepare("SELECT COUNT(*) c FROM file_provenance WHERE action='share'").get() as any).c).toBe(2);
  });

  it('a file already under shared/ is a no-op duplicate with NO provenance', () => {
    const sharedAbsolute = join(root, 'shared', 'Some', 'Album', '01 - Already.mp3');
    putInShared('Some/Album/01 - Already.mp3');
    const r = shareLocalFile(db, 1, local({ localPath: sharedAbsolute, title: 'Already', album: 'Album' }));
    expect(r.duplicate).toBe(true);
    expect(r.path).toBe(sharedAbsolute);
    expect((db.prepare('SELECT used_bytes FROM users').get() as any).used_bytes).toBe(0);
    expect((db.prepare('SELECT COUNT(*) c FROM file_provenance').get() as any).c).toBe(0);
  });

  it('enforces quota', () => {
    db.prepare('UPDATE users SET quota_bytes = 100').run();
    expect(() => shareLocalFile(db, 1, local())).toThrow(/quota/i);
  });

  it('adds a higher-quality share alongside the lower-quality pool copy (non-destructive)', () => {
    // Existing pool copy is the MP3 (charged 500).
    const r1 = shareLocalFile(db, 1, local());
    expect(r1.path).toBe(join(root, 'shared', 'Band', 'Hits', '01 - Song.mp3'));

    // Share a FLAC of the same song (same artist/title/album identity).
    const flacSrc = join(root, 'users', 'u', 'Band', 'Hits', '01 - Song.flac');
    writeFileSync(flacSrc, Buffer.alloc(2000, 9));
    const r2 = shareLocalFile(db, 1, local({ localPath: flacSrc }));

    expect(r2.duplicate).toBe(false);
    expect(r2.path).toBe(join(root, 'shared', 'Band', 'Hits', '01 - Song.flac'));
    expect(existsSync(r2.path)).toBe(true);
    // Non-destructive: the old MP3 stays on disk, no admin_remove.
    expect(existsSync(r1.path)).toBe(true);
    expect((db.prepare("SELECT COUNT(*) c FROM file_provenance WHERE action='admin_remove'").get() as any).c).toBe(0);
    // Both copies count against quota (500 for the MP3 + 2000 for the FLAC).
    expect((db.prepare('SELECT used_bytes FROM users').get() as any).used_bytes).toBe(2500);
  });
});

describe('claimTrack', () => {
  it('copies a shared file into the personal library', () => {
    const sharedAbsolute = join(root, 'shared', 'Other', 'Album', '02 - Track.mp3');
    putInShared('Other/Album/02 - Track.mp3');
    const s = song({ path: sharedAbsolute });
    const r = claimTrack(db, 1, s);
    expect(existsSync(r.path)).toBe(true);
    expect(r.path).toContain(join(root, 'users', 'u'));
    expect((db.prepare("SELECT COUNT(*) c FROM file_provenance WHERE action='claim'").get() as any).c).toBe(1);
  });

  it('rejects a second claim of the same file (already in your library)', () => {
    const sharedAbsolute = join(root, 'shared', 'Other', 'Album', '02 - Track.mp3');
    putInShared('Other/Album/02 - Track.mp3');
    const s = song({ path: sharedAbsolute });
    claimTrack(db, 1, s); // first claim: ok
    expect(() => claimTrack(db, 1, s)).toThrow(/already in your library/);
  });

  it('rejects claiming a personal library path (not in the shared pool)', () => {
    const personalPath = join(root, 'users', 'u', 'Band', 'Hits', '01 - Song.mp3');
    expect(() => claimTrack(db, 1, song({ path: personalPath })))
      .toThrow(/not in the shared pool/);
  });

  it('rejects a track with no path', () => {
    expect(() => claimTrack(db, 1, song({ path: undefined })))
      .toThrow(/no path|Subsonic\.DefaultReportRealPath/);
  });
});

describe('copyWithProvenance quota cleanup', () => {
  it('leaves no dest file behind when quota is exceeded', () => {
    const sharedAbsolute = join(root, 'shared', 'Other', 'Album', '02 - Track.mp3');
    putInShared('Other/Album/02 - Track.mp3');
    // Set quota to 0 so any copy attempt is refused
    db.prepare('UPDATE users SET quota_bytes = 0').run();
    const destPath = join(root, 'users', 'u', 'Other', 'Album', '02 - Track.mp3');
    expect(() => claimTrack(db, 1, song({ path: sharedAbsolute }))).toThrow(/quota/i);
    expect(existsSync(destPath)).toBe(false);
  });
});

describe('findSharedDuplicate', () => {
  // Put a shared file on disk with a provenance row (findSharedDuplicate filters
  // to rows whose file still exists).
  function seedShared(relPath: string, prov: { mbid?: string | null; artist?: string; title?: string; album?: string; size?: number }) {
    putInShared(relPath, Buffer.alloc(prov.size ?? 500, 1));
    db.prepare(
      `INSERT INTO file_provenance (file_path, mbid, artist, title, album, action, acting_username, size_bytes)
       VALUES (?, ?, ?, ?, ?, 'share', 'u', ?)`
    ).run(join(root, 'shared', relPath), prov.mbid ?? null, prov.artist ?? null, prov.title ?? null, prov.album ?? null, prov.size ?? 500);
  }

  it('matches by artist+title+album case-insensitively', () => {
    shareTrack(db, 1, song());
    expect(findSharedDuplicate(db, { artist: 'BAND', title: 'song', album: 'hits', mbid: null })).toBeTruthy();
    expect(findSharedDuplicate(db, { artist: 'Other', title: 'song', album: 'hits', mbid: null })).toBeNull();
  });

  it('matches by MBID only within the SAME album (compilations must not block studio albums)', () => {
    seedShared('R.E.M./In Time/01.mp3', { mbid: 'rec-losing', artist: 'R.E.M.', title: 'Losing My Religion', album: 'In Time' });
    // Same recording on a DIFFERENT album (the studio LP) is NOT a duplicate.
    expect(findSharedDuplicate(db, { mbid: 'rec-losing', artist: 'R.E.M.', title: 'Losing My Religion', album: 'Out of Time' })).toBeNull();
    // Same recording on the SAME album still dedupes.
    expect(findSharedDuplicate(db, { mbid: 'rec-losing', artist: 'R.E.M.', title: 'Losing My Religion', album: 'In Time' })).toBeTruthy();
  });

  it('returns the existing copy path, size, and suffix for quality comparison', () => {
    seedShared('Band/Hits/01.mp3', { mbid: 'rec-x', artist: 'Band', title: 'Song', album: 'Hits', size: 777 });
    const dup = findSharedDuplicate(db, { mbid: 'rec-x', artist: 'Band', title: 'Song', album: 'Hits' });
    expect(dup).toMatchObject({ path: join(root, 'shared', 'Band/Hits/01.mp3'), sizeBytes: 777, suffix: 'mp3' });
  });
});

describe('listSharedContributions', () => {
  it('returns shared-pool files newest-first with correct metadata', () => {
    shareTrack(db, 1, song());
    const contributions = listSharedContributions(db);
    expect(contributions.length).toBe(1);
    expect(contributions[0].acting_username).toBe('u');
    expect(contributions[0].title).toBe('Song');
    expect(contributions[0].artist).toBe('Band');
    expect(contributions[0].album).toBe('Hits');
    expect(contributions[0].file_path).toContain(join(root, 'shared'));
  });

  it('dedupes by file_path keeping newest row', () => {
    // First share creates the file
    shareTrack(db, 1, song());
    // Second share of same song records a second provenance row (duplicate=true) but points to same file_path
    shareTrack(db, 1, song({ id: 's1-copy' }));
    const contributions = listSharedContributions(db);
    // Should only return one entry per unique file
    expect(contributions.length).toBe(1);
  });

  it('excludes files that no longer exist on disk', () => {
    const r = shareTrack(db, 1, song());
    // Remove the actual file
    unlinkSync(r.path);
    const contributions = listSharedContributions(db);
    expect(contributions.length).toBe(0);
  });

  it('returns empty array when nothing has been shared', () => {
    expect(listSharedContributions(db)).toHaveLength(0);
  });

  it('returns distinct uploaders list via contributions', () => {
    // Add second user
    db.prepare(
      `INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc, quota_bytes, library_path)
       VALUES ('v','h','member','v','e', 1000000, ?)`
    ).run(join(root, 'users', 'v'));
    mkdirSync(join(root, 'users', 'v', 'Band', 'Hits'), { recursive: true });
    writeFileSync(join(root, 'users', 'v', 'Band', 'Hits', '02 - Other.mp3'), Buffer.alloc(500, 3));

    shareTrack(db, 1, song());
    shareTrack(db, 2, song({ id: 's2', title: 'Other', path: join(root, 'users', 'v', 'Band', 'Hits', '02 - Other.mp3') }));

    const contributions = listSharedContributions(db);
    const uploaders = [...new Set(contributions.map((c) => c.acting_username))];
    expect(uploaders).toContain('u');
    expect(uploaders).toContain('v');
  });
});

describe('isSharedSong', () => {
  it('returns true for a song whose path is under the shared tree', () => {
    const sharedPath = join(root, 'shared', 'Artist', 'Album', '01.mp3');
    expect(isSharedSong({ path: sharedPath })).toBe(true);
  });

  it('returns false for a song whose path is under a user library', () => {
    const userPath = join(root, 'users', 'u', 'Band', 'Hits', '01 - Song.mp3');
    expect(isSharedSong({ path: userPath })).toBe(false);
  });

  it('returns false when path is missing', () => {
    expect(isSharedSong({ path: undefined })).toBe(false);
  });

  it('returns false when path is outside the music tree', () => {
    expect(isSharedSong({ path: '/etc/passwd' })).toBe(false);
  });
});
