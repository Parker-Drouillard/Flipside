import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from './db';
import { ingestAlbum, processIngestSidecars, type IngestPayload } from './ingest';

let db: Db;
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ingest-'));
  db = openDb(':memory:');
  process.env.MUSIC_ROOT = root;
  // A real member, so we can assert CD ingestion never touches anyone's quota.
  db.prepare(
    `INSERT INTO users (username, password_hash, role, nav_user, nav_password_enc, quota_bytes, used_bytes, library_path)
     VALUES ('alice','h','member','alice','e', 1000000, 0, ?)`
  ).run(join(root, 'users', 'alice'));
  return () => rmSync(root, { recursive: true, force: true });
});

function payload(over: Partial<IngestPayload> = {}): IngestPayload {
  return {
    source: 'CD',
    ingested_at: '2026-06-13T20:15:00Z',
    drive: '/dev/sr0',
    musicbrainz_album_id: 'alb-1',
    accuraterip: '12/12 confident',
    artist: 'Artist',
    album: 'Album',
    tracks: [
      { path: 'shared/Artist/Album/01.flac', title: 'Track One', track: 1, musicbrainz_recording_id: 'rec-1', size_bytes: 1000 },
      { path: 'shared/Artist/Album/02.flac', title: 'Track Two', track: 2, musicbrainz_recording_id: 'rec-2', size_bytes: 2000 }
    ],
    ...over
  };
}

describe('ingestAlbum', () => {
  it('records cd-ingest provenance for every track (source=cd) and an album ingest_events row, charging no quota', () => {
    const r = ingestAlbum(db, payload());

    expect(r).toEqual({ inserted: 2, skipped: 0, album: 'Album' });

    const rows = db.prepare('SELECT * FROM file_provenance ORDER BY id').all() as any[];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      action: 'upload',
      source: 'cd',
      acting_username: 'cd-ingest',
      artist: 'Artist',
      title: 'Track One',
      album: 'Album',
      mbid: 'rec-1',
      file_path: join(root, 'shared/Artist/Album/01.flac'),
      size_bytes: 1000,
      created_at: '2026-06-13T20:15:00Z'
    });

    const events = db.prepare('SELECT * FROM ingest_events').all() as any[];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      source: 'cd',
      artist: 'Artist',
      album: 'Album',
      musicbrainz_album_id: 'alb-1',
      accuraterip: '12/12 confident',
      drive: '/dev/sr0',
      track_count: 2
    });

    // Communal ingest must not consume any member's quota.
    expect((db.prepare(`SELECT used_bytes FROM users WHERE username='alice'`).get() as any).used_bytes).toBe(0);
  });

  it('is idempotent: re-ingesting the same album inserts nothing new', () => {
    ingestAlbum(db, payload());
    const r2 = ingestAlbum(db, payload());

    expect(r2).toEqual({ inserted: 0, skipped: 2, album: 'Album' });
    expect((db.prepare('SELECT COUNT(*) c FROM file_provenance').get() as any).c).toBe(2);
    // No fresh audit row when nothing new was ingested.
    expect((db.prepare('SELECT COUNT(*) c FROM ingest_events').get() as any).c).toBe(1);
  });

  it('skips a track already present in the shared pool by MusicBrainz id (different path)', () => {
    // A user already shared this recording at a different shared path (file on disk,
    // since dedup only counts a duplicate whose file actually exists).
    const existingPath = join(root, 'shared/Other/Path/track.flac');
    mkdirSync(dirname(existingPath), { recursive: true });
    writeFileSync(existingPath, 'x');
    db.prepare(
      `INSERT INTO file_provenance (file_path, mbid, artist, title, album, action, acting_username, size_bytes)
       VALUES (?, 'rec-1', 'Artist', 'Track One', 'Album', 'share', 'alice', 500)`
    ).run(existingPath);

    const r = ingestAlbum(db, payload());

    expect(r.inserted).toBe(1); // only track 2 is new
    expect(r.skipped).toBe(1);
  });

  it('records a higher-quality rip alongside a lower-quality pooled copy (display layer prefers it, files untouched)', () => {
    // alice shared an MP3 of track 1 (same album) and was charged for it.
    const oldPath = join(root, 'shared/Artist/Album/01.mp3');
    mkdirSync(dirname(oldPath), { recursive: true });
    writeFileSync(oldPath, 'lo-fi');
    db.prepare(
      `INSERT INTO file_provenance (file_path, mbid, artist, title, album, action, acting_username, size_bytes)
       VALUES (?, 'rec-1', 'Artist', 'Track One', 'Album', 'share', 'alice', 500)`
    ).run(oldPath);
    db.prepare("UPDATE users SET used_bytes = 500 WHERE username = 'alice'").run();

    // Ingest the FLAC rip (track 1 is a lossless upgrade, track 2 is new).
    const r = ingestAlbum(db, payload());

    expect(r.inserted).toBe(2);
    expect(r.skipped).toBe(0);
    // Non-destructive: the lower-quality file stays on disk, no admin_remove.
    expect(existsSync(oldPath)).toBe(true);
    expect((db.prepare("SELECT COUNT(*) c FROM file_provenance WHERE action='admin_remove'").get() as any).c).toBe(0);
    // The new FLAC is recorded so the pool/display layer can prefer it.
    expect((db.prepare("SELECT COUNT(*) c FROM file_provenance WHERE action='upload' AND file_path=?")
      .get(join(root, 'shared/Artist/Album/01.flac')) as any).c).toBe(1);
    // No quota change: CD ingest never charges, and the existing share stays charged.
    expect((db.prepare("SELECT used_bytes FROM users WHERE username='alice'").get() as any).used_bytes).toBe(500);
  });

  it('does NOT upgrade when the pooled copy is equal-or-higher quality (same-format re-rip)', () => {
    const oldPath = join(root, 'shared/Other/Path/01.flac');
    mkdirSync(dirname(oldPath), { recursive: true });
    writeFileSync(oldPath, 'x');
    db.prepare(
      `INSERT INTO file_provenance (file_path, mbid, artist, title, album, action, acting_username, size_bytes)
       VALUES (?, 'rec-1', 'Artist', 'Track One', 'Album', 'share', 'alice', 500)`
    ).run(oldPath);

    const r = ingestAlbum(db, payload());

    expect(r.inserted).toBe(1); // only track 2 is new; track 1 (flac vs flac) is skipped
    expect(r.skipped).toBe(1);
    expect(existsSync(oldPath)).toBe(true); // existing copy untouched
  });

  it('rejects a track path that escapes the music root', () => {
    expect(() =>
      ingestAlbum(db, payload({ tracks: [{ path: '../../etc/evil.flac', title: 'x', size_bytes: 1 }] }))
    ).toThrow(/escapes music root/);
  });
});

describe('processIngestSidecars', () => {
  // A sidecar lists tracks by FILENAME; the sweeper derives the path from the
  // sidecar's own location under shared/.
  function sidecar(over: Record<string, unknown> = {}) {
    return {
      source: 'CD',
      ingested_at: '2026-06-13T20:15:00Z',
      drive: '/dev/sr0',
      musicbrainz_album_id: 'alb-1',
      accuraterip: '12/12 confident',
      artist: 'Artist',
      album: 'Album',
      tracks: [
        { file: '01.flac', title: 'Track One', track: 1, musicbrainz_recording_id: 'rec-1', size_bytes: 1000 },
        { file: '02.flac', title: 'Track Two', track: 2, musicbrainz_recording_id: 'rec-2', size_bytes: 2000 }
      ],
      ...over
    };
  }

  function writeSidecar(relDir: string, content: unknown) {
    const dir = join(root, relDir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.ingest.json'), typeof content === 'string' ? content : JSON.stringify(content));
  }

  it('processes a valid sidecar: records provenance for each file and marks it .done', () => {
    writeSidecar('shared/Artist/Album', sidecar());

    const r = processIngestSidecars(db);

    expect(r).toMatchObject({ processed: 1, inserted: 2, failed: 0 });
    const rows = db.prepare('SELECT * FROM file_provenance ORDER BY id').all() as any[];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      source: 'cd',
      acting_username: 'cd-ingest',
      title: 'Track One',
      file_path: join(root, 'shared/Artist/Album/01.flac')
    });
    // Sidecar consumed so it isn't reprocessed.
    expect(existsSync(join(root, 'shared/Artist/Album/.ingest.json'))).toBe(false);
    expect(existsSync(join(root, 'shared/Artist/Album/.ingest.json.done'))).toBe(true);
  });

  it('skips a malformed sidecar (marks it .bad) without aborting the rest of the sweep', () => {
    writeSidecar('shared/Good/Album', sidecar({ artist: 'Good' }));
    writeSidecar('shared/Bad/Album', '{ this is not json');

    const r = processIngestSidecars(db);

    expect(r.processed).toBe(1);
    expect(r.failed).toBe(1);
    expect((db.prepare('SELECT COUNT(*) c FROM file_provenance').get() as any).c).toBe(2);
    expect(existsSync(join(root, 'shared/Bad/Album/.ingest.json.bad'))).toBe(true);
  });

  it('logs the sidecar path and error instead of swallowing a failure silently', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeSidecar('shared/Bad/Album', '{ this is not json');

    processIngestSidecars(db);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('.ingest.json'), expect.anything());
    warn.mockRestore();
  });

  it('does not reprocess a sidecar already marked .done', () => {
    writeSidecar('shared/Artist/Album', sidecar());
    processIngestSidecars(db);
    const r2 = processIngestSidecars(db);

    expect(r2.processed).toBe(0);
    expect((db.prepare('SELECT COUNT(*) c FROM file_provenance').get() as any).c).toBe(2);
  });
});
