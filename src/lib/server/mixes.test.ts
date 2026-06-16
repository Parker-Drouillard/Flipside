import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from './db';
import { buildMixes, collectMixTracks, heardAlbumNames, topGenres, type MixClient } from './mixes';
import type { SubsonicAlbum } from './subsonic';

let db: Db;
let trackSeq = 0;

beforeEach(() => {
  db = openDb(':memory:');
  db.prepare(
    `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('alice','h','alice','e')`
  ).run();
  trackSeq = 0;
});

/** Record a play. `agoDays` shifts played_at into the past for recency tests. */
function play(album: string | null, genre: string | null, agoDays = 0) {
  db.prepare(
    `INSERT INTO play_events (user_id, track_id, album, genre, played_at)
     VALUES (1, ?, ?, ?, datetime('now', ?))`
  ).run(`t${++trackSeq}`, album, genre, `-${agoDays} days`);
}

const album = (id: string, name: string): SubsonicAlbum => ({ id, name, artist: 'X', coverArt: `c-${id}` });

/** A fake Subsonic with a couple of albums per genre and two starred albums. */
const fakeClient: MixClient = {
  async getAlbumsByGenre(genre) {
    return [album(`${genre}-1`, `${genre} One`), album(`${genre}-2`, `${genre} Two`)];
  },
  async getStarred2() {
    return { album: [album('s1', 'Old Fave'), album('s2', 'Another Fave')] };
  }
};

describe('heardAlbumNames / topGenres', () => {
  it('collects distinct heard album names, case-insensitively', () => {
    play('Kind of Blue', 'Jazz');
    play('KIND OF BLUE', 'Jazz');
    expect(heardAlbumNames(db, 1)).toEqual(new Set(['kind of blue']));
  });

  it('ranks genres by recent play count', () => {
    play('a', 'Jazz');
    play('b', 'Jazz');
    play('c', 'Rock');
    expect(topGenres(db, 1, 3)).toEqual(['Jazz', 'Rock']);
  });

  it('ignores plays older than 90 days for top genres', () => {
    play('a', 'Jazz', 200);
    expect(topGenres(db, 1, 3)).toEqual([]);
  });
});

describe('collectMixTracks', () => {
  const song = (id: string, title: string, mb?: string) => ({ id, title, ...(mb ? { musicBrainzId: mb } : {}) });

  it('concatenates album songs in order', () => {
    const albums = [{ song: [song('1', 'A'), song('2', 'B')] }, { song: [song('3', 'C')] }];
    expect(collectMixTracks(albums).map((s) => s.id)).toEqual(['1', '2', '3']);
  });

  it('dedupes across albums and tolerates null/empty albums', () => {
    const albums = [{ song: [song('1', 'A', 'mb1')] }, null, { song: [song('2', 'A', 'mb1')] }, { song: undefined }];
    expect(collectMixTracks(albums as any).map((s) => s.id)).toEqual(['1']);
  });

  it('caps the queue length', () => {
    const albums = [{ song: Array.from({ length: 100 }, (_, i) => song(`${i}`, `T${i}`)) }];
    expect(collectMixTracks(albums, 60)).toHaveLength(60);
  });
});

describe('buildMixes', () => {
  it('builds a Daily Mix from the top genre', async () => {
    play('a', 'Jazz');
    play('b', 'Jazz');
    const mixes = await buildMixes(db, fakeClient, 1, []);
    const jazz = mixes.find((m) => m.id === 'genre:Jazz');
    expect(jazz).toBeTruthy();
    expect(jazz!.title).toBe('Jazz Mix');
    expect(jazz!.albumIds).toEqual(['Jazz-1', 'Jazz-2']);
    expect(jazz!.coverArtIds.length).toBeGreaterThan(0);
  });

  it('Rediscover includes starred albums not played recently', async () => {
    play('Something', 'Jazz'); // gives a top genre but no starred recency
    const mixes = await buildMixes(db, fakeClient, 1, []);
    const red = mixes.find((m) => m.id === 'rediscover');
    expect(red).toBeTruthy();
    expect(red!.albumIds).toEqual(['s1', 's2']);
  });

  it('Rediscover excludes a starred album played within the recent window', async () => {
    play('Old Fave', 'Jazz', 1); // recent play of a starred album
    const mixes = await buildMixes(db, fakeClient, 1, []);
    const red = mixes.find((m) => m.id === 'rediscover');
    // only 'Another Fave' remains → below the 2-album threshold → no rediscover mix
    expect(red).toBeUndefined();
  });

  it('Fresh excludes albums the user has already heard', async () => {
    play('Heard Album', 'Jazz');
    const newest = [album('n1', 'Heard Album'), album('n2', 'New One'), album('n3', 'New Two')];
    const mixes = await buildMixes(db, fakeClient, 1, newest);
    const fresh = mixes.find((m) => m.id === 'fresh');
    expect(fresh).toBeTruthy();
    expect(fresh!.albumIds).toEqual(['n2', 'n3']);
  });

  it('falls back to the full newest list when too few are unheard', async () => {
    play('Heard A', null); // no genre → no genre mix; marks names heard
    play('Heard B', null);
    const noStar: MixClient = {
      getAlbumsByGenre: fakeClient.getAlbumsByGenre,
      async getStarred2() {
        return {}; // no starred → no rediscover
      }
    };
    const newest = [album('n1', 'Heard A'), album('n2', 'Heard B'), album('n3', 'New One')];
    const mixes = await buildMixes(db, noStar, 1, newest);
    // only n3 is unheard (<2) → Fresh skipped → fallback seeds the full newest list
    expect(mixes).toHaveLength(1);
    expect(mixes[0].id).toBe('fresh');
    expect(mixes[0].albumIds).toEqual(['n1', 'n2', 'n3']);
  });

  it('returns no mixes when there is nothing to build from', async () => {
    const empty: MixClient = {
      async getAlbumsByGenre() {
        return [];
      },
      async getStarred2() {
        return {};
      }
    };
    expect(await buildMixes(db, empty, 1, [])).toEqual([]);
  });

  it('degrades gracefully when the Subsonic client throws', async () => {
    play('a', 'Jazz');
    play('b', 'Jazz');
    const throwingClient: MixClient = {
      async getAlbumsByGenre() {
        throw new Error('subsonic down');
      },
      async getStarred2() {
        throw new Error('subsonic down');
      }
    };
    const newest = [album('n1', 'New One'), album('n2', 'New Two')];
    const mixes = await buildMixes(db, throwingClient, 1, newest);
    // genre + rediscover both failed, but Fresh still builds from newest
    expect(mixes.map((m) => m.id)).toEqual(['fresh']);
  });
});
