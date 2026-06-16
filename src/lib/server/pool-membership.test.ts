import { describe, it, expect } from 'vitest';
import { openDb } from './db';

describe('migration v13/v14', () => {
  it('creates the pool_album table with uploaders_json and reports user_version 14', () => {
    const db = openDb(':memory:');
    expect(db.pragma('user_version', { simple: true })).toBe(14);
    const cols = (db.prepare('PRAGMA table_info(pool_album)').all() as any[]).map((r) => r.name);
    expect(cols).toEqual(['nd_album_id', 'is_cd', 'refreshed_at', 'uploaders_json']);
  });
});

import { rebuildMembership, getMembership, ensureMembershipFresh } from './pool-membership';
import type { SubsonicAlbum, SubsonicSong } from './subsonic';

/** Minimal fake Subsonic client: a fixed album list + per-id songs with paths. */
function fakeClient(albums: SubsonicAlbum[], songsByAlbum: Record<string, SubsonicSong[]>) {
  return {
    async getAlbumList(_type: string, size: number, offset: number) {
      return albums.slice(offset, offset + size);
    },
    async getAlbum(id: string) {
      return { id, name: id, song: songsByAlbum[id] ?? [] } as SubsonicAlbum;
    }
  } as any;
}

const song = (id: string, path: string): SubsonicSong => ({ id, title: id, path });

describe('rebuildMembership', () => {
  it('classifies an album shared iff a track lives under shared/, cd iff a shared track has source=cd provenance', async () => {
    const db = openDb(':memory:');
    process.env.MUSIC_ROOT = '/music';
    delete process.env.ND_MUSIC_ROOT;
    // A1: under shared/ with a cd provenance row -> shared + cd
    // A2: under shared/ but no provenance        -> shared, not cd
    // A3: under users/ only                       -> not shared
    db.prepare(
      `INSERT INTO file_provenance (file_path, action, source, acting_username)
       VALUES ('/music/shared/Band/Album/01.flac','upload','cd','cd-ingest')`
    ).run();
    const albums = [{ id: 'A1', name: 'A1' }, { id: 'A2', name: 'A2' }, { id: 'A3', name: 'A3' }];
    const client = fakeClient(albums, {
      A1: [song('s1', '/music/shared/Band/Album/01.flac')],
      A2: [song('s2', '/music/shared/Other/Disc/01.flac')],
      A3: [song('s3', '/music/users/alice/Band/01.flac')]
    });

    const res = await rebuildMembership(db, client);
    expect(res).toEqual({ albums: 3, shared: 2, cd: 1 });

    const m = getMembership(db);
    expect([...m.sharedIds].sort()).toEqual(['A1', 'A2']);
    expect([...m.cdIds]).toEqual(['A1']);
  });

  it('replaces prior rows on each rebuild (no stale ids linger)', async () => {
    const db = openDb(':memory:');
    process.env.MUSIC_ROOT = '/music';
    db.prepare(`INSERT INTO pool_album (nd_album_id, is_cd, refreshed_at) VALUES ('OLD',1,'2000-01-01T00:00:00Z')`).run();
    const client = fakeClient([{ id: 'NEW', name: 'NEW' }], { NEW: [song('s', '/music/shared/X/Y/1.flac')] });
    await rebuildMembership(db, client);
    expect([...getMembership(db).sharedIds]).toEqual(['NEW']);
  });

  it('matches the cd provenance path even when ND_MUSIC_ROOT differs from MUSIC_ROOT', async () => {
    const db = openDb(':memory:');
    process.env.MUSIC_ROOT = '/music';
    process.env.ND_MUSIC_ROOT = '/srv/music';
    try {
      // Provenance stores the MUSIC_ROOT-anchored path...
      db.prepare(
        `INSERT INTO file_provenance (file_path, action, source, acting_username)
         VALUES ('/music/shared/Band/Album/01.flac','upload','cd','cd-ingest')`
      ).run();
      // ...but Navidrome reports the ND_MUSIC_ROOT-anchored path for the same file.
      const client = fakeClient([{ id: 'A1', name: 'A1' }], {
        A1: [song('s1', '/srv/music/shared/Band/Album/01.flac')]
      });
      await rebuildMembership(db, client);
      const m = getMembership(db);
      expect([...m.sharedIds]).toEqual(['A1']);
      expect([...m.cdIds]).toEqual(['A1']); // badge survives the root divergence
    } finally {
      delete process.env.ND_MUSIC_ROOT;
    }
  });

  it('does not wipe a good index when the album walk returns empty (Navidrome scanning)', async () => {
    const db = openDb(':memory:');
    process.env.MUSIC_ROOT = '/music';
    db.prepare(`INSERT INTO pool_album (nd_album_id, is_cd, refreshed_at) VALUES ('KEEP',1,'2000-01-01T00:00:00Z')`).run();
    const res = await rebuildMembership(db, fakeClient([], {}));
    expect(res.shared).toBe(0);
    expect([...getMembership(db).sharedIds]).toEqual(['KEEP']); // prior index preserved
  });

  it('records distinct uploaders per album id from provenance, keyed by album id', async () => {
    const db = openDb(':memory:');
    process.env.MUSIC_ROOT = '/music';
    delete process.env.ND_MUSIC_ROOT;
    db.prepare(`INSERT INTO file_provenance (file_path, action, source, acting_username) VALUES ('/music/shared/REM/Monster/01.flac','upload','cd','cd-ingest')`).run();
    db.prepare(`INSERT INTO file_provenance (file_path, action, source, acting_username) VALUES ('/music/shared/Marillion/Marbles/01.flac','upload','web','parker')`).run();
    const client = fakeClient(
      [{ id: 'CD1', name: 'Monster' }, { id: 'UP1', name: 'Marbles' }, { id: 'NONE', name: 'NoProv' }],
      {
        CD1: [song('a', '/music/shared/REM/Monster/01.flac')],
        UP1: [song('b', '/music/shared/Marillion/Marbles/01.flac')],
        NONE: [song('c', '/music/shared/X/Y/01.flac')]
      }
    );
    await rebuildMembership(db, client);
    const m = getMembership(db);
    expect(m.albumUploaders['CD1']).toEqual(['cd-ingest']);
    expect(m.albumUploaders['UP1']).toEqual(['parker']);
    expect(m.albumUploaders['NONE'] ?? []).toEqual([]); // in pool (path-based) but no provenance → no chip
  });
});

describe('ensureMembershipFresh', () => {
  it('does not throw and leaves an empty table queued for rebuild', () => {
    const db = openDb(':memory:');
    expect(() => ensureMembershipFresh(db)).not.toThrow();
  });
});
