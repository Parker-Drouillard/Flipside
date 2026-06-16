import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { SubsonicClient, streamParamsForQuality, pickQuality } from './subsonic';

function okBody(extra: object = {}) {
  return { 'subsonic-response': { status: 'ok', version: '1.16.1', ...extra } };
}

afterEach(() => vi.unstubAllGlobals());

describe('SubsonicClient', () => {
  it('signs requests with salted md5 token', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(okBody())));
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'parker', 'pw');
    await c.ping();
    const calls = fetchMock.mock.calls as unknown[][];
    const url = new URL(calls[0][0] as string);
    expect(url.pathname).toBe('/rest/ping');
    expect(url.searchParams.get('u')).toBe('parker');
    const salt = url.searchParams.get('s')!;
    const expected = createHash('md5').update('pw' + salt).digest('hex');
    expect(url.searchParams.get('t')).toBe(expected);
    expect(url.searchParams.get('f')).toBe('json');
  });

  it('throws on subsonic-level failure', async () => {
    const body = {
      'subsonic-response': { status: 'failed', error: { code: 40, message: 'Wrong username or password' } }
    };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body))));
    const c = new SubsonicClient('http://nav:4533', 'p', 'bad');
    await expect(c.ping()).rejects.toThrow(/Wrong username/);
  });

  it('returns parsed payloads', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({ searchResult3: { song: [{ id: '1', title: 'A' }] } })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const r = await c.search('beatles');
    expect(r.song?.[0].title).toBe('A');
  });

  it('rejects with HTTP error message on non-OK response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    await expect(c.ping()).rejects.toThrow(/HTTP 503/);
  });

  it('builds a signed stream URL', () => {
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const url = new URL(c.streamUrl('track-9'));
    expect(url.pathname).toBe('/rest/stream');
    expect(url.searchParams.get('id')).toBe('track-9');
    expect(url.searchParams.get('t')).toBeTruthy();
  });

  it('streamUrl with no opts omits transcoding params (serves the original file)', () => {
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const url = new URL(c.streamUrl('t1'));
    expect(url.searchParams.get('format')).toBeNull();
    expect(url.searchParams.get('maxBitRate')).toBeNull();
  });

  it('streamUrl applies format and maxBitRate when given', () => {
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const url = new URL(c.streamUrl('t1', { format: 'mp3', maxBitRate: '320' }));
    expect(url.searchParams.get('id')).toBe('t1');
    expect(url.searchParams.get('format')).toBe('mp3');
    expect(url.searchParams.get('maxBitRate')).toBe('320');
  });

  it('streamParamsForQuality maps quality tiers to subsonic params', () => {
    expect(streamParamsForQuality('lossless')).toEqual({ format: 'raw' });
    expect(streamParamsForQuality('high')).toEqual({ format: 'mp3', maxBitRate: '320' });
    expect(streamParamsForQuality('saver')).toEqual({ format: 'mp3', maxBitRate: '128' });
  });

  it('pickQuality prefers a valid override, then the stored setting, else high', () => {
    expect(pickQuality('saver', 'lossless')).toBe('lossless'); // session override wins
    expect(pickQuality('saver', null)).toBe('saver');          // stored setting
    expect(pickQuality('saver', 'bogus')).toBe('saver');       // invalid override ignored
    expect(pickQuality(undefined, null)).toBe('high');         // default
    expect(pickQuality('nonsense', null)).toBe('high');        // invalid stored ignored
  });

  it('fetches random songs', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({ randomSongs: { song: [{ id: 'r1', title: 'R' }] } })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const songs = await c.getRandomSongs(5);
    expect(songs[0].id).toBe('r1');
  });

  it('fetches a single song by id', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({ song: { id: 's9', title: 'S', genre: 'Jazz', musicBrainzId: 'mb-9' } })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const song = await c.getSong('s9');
    expect(song.genre).toBe('Jazz');
  });

  it('triggers a scan', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(okBody({ scanStatus: { scanning: true } }))));
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'admin', 'pw');
    await c.startScan();
    const calls = fetchMock.mock.calls as unknown[][];
    expect(calls[0][0]).toContain('/rest/startScan');
  });

  // ── Playlists ────────────────────────────────────────────────────────────

  it('getPlaylists returns list from playlists.playlist', async () => {
    const playlists = [
      { id: 'p1', name: 'Chill', songCount: 5, duration: 1200 },
      { id: 'p2', name: 'Hype', songCount: 10, duration: 2400 },
    ];
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({ playlists: { playlist: playlists } })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const result = await c.getPlaylists();
    expect(result).toHaveLength(2);
    expect(result[0].id).toBe('p1');
    expect(result[1].name).toBe('Hype');
  });

  it('getPlaylists returns empty array when playlists.playlist is missing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({ playlists: {} })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const result = await c.getPlaylists();
    expect(result).toEqual([]);
  });

  it('getPlaylist normalizes entry to song', async () => {
    const entries = [
      { id: 's1', title: 'Track One', artist: 'Artist A' },
      { id: 's2', title: 'Track Two', artist: 'Artist B' },
    ];
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({
        playlist: { id: 'p1', name: 'Chill', entry: entries }
      })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const playlist = await c.getPlaylist('p1');
    expect(playlist.id).toBe('p1');
    expect(playlist.song).toHaveLength(2);
    expect(playlist.song![0].id).toBe('s1');
    expect(playlist.song![1].title).toBe('Track Two');
    expect((playlist as any).entry).toBeUndefined();
  });

  it('getPlaylist returns empty song array when entry is missing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({
        playlist: { id: 'p1', name: 'Empty' }
      })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const playlist = await c.getPlaylist('p1');
    expect(playlist.song).toEqual([]);
  });

  it('createPlaylist passes the name param and returns playlist', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(okBody({ playlist: { id: 'p3', name: 'New List' } })))
    );
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const playlist = await c.createPlaylist('New List');
    expect(playlist.id).toBe('p3');
    expect(playlist.name).toBe('New List');
    const url = new URL((fetchMock.mock.calls[0] as unknown[])[0] as string);
    expect(url.pathname).toBe('/rest/createPlaylist');
    expect(url.searchParams.get('name')).toBe('New List');
  });

  it('deletePlaylist sends the id param', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(okBody()))
    );
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    await c.deletePlaylist('p1');
    const url = new URL((fetchMock.mock.calls[0] as unknown[])[0] as string);
    expect(url.pathname).toBe('/rest/deletePlaylist');
    expect(url.searchParams.get('id')).toBe('p1');
  });

  it('addToPlaylist sends playlistId and songIdToAdd params', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(okBody()))
    );
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    await c.addToPlaylist('p1', 's99');
    const url = new URL((fetchMock.mock.calls[0] as unknown[])[0] as string);
    expect(url.pathname).toBe('/rest/updatePlaylist');
    expect(url.searchParams.get('playlistId')).toBe('p1');
    expect(url.searchParams.get('songIdToAdd')).toBe('s99');
  });

  it('removeFromPlaylist sends playlistId and songIndexToRemove params', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(okBody()))
    );
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    await c.removeFromPlaylist('p1', 3);
    const url = new URL((fetchMock.mock.calls[0] as unknown[])[0] as string);
    expect(url.pathname).toBe('/rest/updatePlaylist');
    expect(url.searchParams.get('playlistId')).toBe('p1');
    expect(url.searchParams.get('songIndexToRemove')).toBe('3');
  });

  it('renamePlaylist sends playlistId and name params', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(okBody()))
    );
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    await c.renamePlaylist('p1', 'Renamed List');
    const url = new URL((fetchMock.mock.calls[0] as unknown[])[0] as string);
    expect(url.pathname).toBe('/rest/updatePlaylist');
    expect(url.searchParams.get('playlistId')).toBe('p1');
    expect(url.searchParams.get('name')).toBe('Renamed List');
  });

  // ── Genres ───────────────────────────────────────────────────────────────

  it('getGenres returns genres with value field from genres.genre', async () => {
    const genres = [
      { value: 'Jazz', albumCount: 12 },
      { value: 'Rock', albumCount: 45 },
    ];
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({ genres: { genre: genres } })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const result = await c.getGenres();
    expect(result).toHaveLength(2);
    expect(result[0].value).toBe('Jazz');
    expect(result[0].albumCount).toBe(12);
    expect(result[1].value).toBe('Rock');
  });

  it('getGenres returns empty array when genres.genre is missing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({ genres: {} })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const result = await c.getGenres();
    expect(result).toEqual([]);
  });

  it('getAlbumsByGenre sends type=byGenre and genre param', async () => {
    const albums = [
      { id: 'a1', name: 'Blue Train', artist: 'Coltrane' },
    ];
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(okBody({ albumList2: { album: albums } })))
    );
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const result = await c.getAlbumsByGenre('Jazz', 20, 10);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('a1');
    const url = new URL((fetchMock.mock.calls[0] as unknown[])[0] as string);
    expect(url.pathname).toBe('/rest/getAlbumList2');
    expect(url.searchParams.get('type')).toBe('byGenre');
    expect(url.searchParams.get('genre')).toBe('Jazz');
    expect(url.searchParams.get('size')).toBe('20');
    expect(url.searchParams.get('offset')).toBe('10');
  });

  // ── Favourites / scrobble / library scoping (F2) ───────────────────────────

  it('star sends the id param', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(okBody())));
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    await c.star('s1');
    const url = new URL((fetchMock.mock.calls[0] as unknown[])[0] as string);
    expect(url.pathname).toBe('/rest/star');
    expect(url.searchParams.get('id')).toBe('s1');
  });

  it('unstar sends the id param', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(okBody())));
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    await c.unstar('s1');
    const url = new URL((fetchMock.mock.calls[0] as unknown[])[0] as string);
    expect(url.pathname).toBe('/rest/unstar');
    expect(url.searchParams.get('id')).toBe('s1');
  });

  it('getStarred2 returns the starred song/album/artist sets', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({ starred2: { song: [{ id: 's1', title: 'Liked' }], album: [], artist: [] } })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const r = await c.getStarred2();
    expect(r.song?.[0].id).toBe('s1');
    expect(r.album).toEqual([]);
  });

  it('getStarred2 tolerates a missing starred2 block', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(okBody({})))));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const r = await c.getStarred2();
    expect(r).toEqual({});
  });

  it('scrobble sends id, submission and time', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(okBody())));
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    await c.scrobble('s1', { submission: true, time: 1234 });
    const url = new URL((fetchMock.mock.calls[0] as unknown[])[0] as string);
    expect(url.pathname).toBe('/rest/scrobble');
    expect(url.searchParams.get('id')).toBe('s1');
    expect(url.searchParams.get('submission')).toBe('true');
    expect(url.searchParams.get('time')).toBe('1234');
  });

  it('getAlbumList passes musicFolderId when given (and omits it otherwise)', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(okBody({ albumList2: { album: [] } }))));
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    await c.getAlbumList('alphabeticalByName', 10, 0);
    expect(new URL((fetchMock.mock.calls[0] as unknown[])[0] as string).searchParams.get('musicFolderId')).toBeNull();
    await c.getAlbumList('alphabeticalByName', 10, 0, '5');
    expect(new URL((fetchMock.mock.calls[1] as unknown[])[0] as string).searchParams.get('musicFolderId')).toBe('5');
  });

  it('search passes musicFolderId when given', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(okBody({ searchResult3: {} }))));
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    await c.search('beatles', '5');
    expect(new URL((fetchMock.mock.calls[0] as unknown[])[0] as string).searchParams.get('musicFolderId')).toBe('5');
  });

  // ── Lyrics ───────────────────────────────────────────────────────────────

  it('getLyricsBySongId returns synced lyrics (first synced entry)', async () => {
    const structuredLyrics = [
      {
        lang: 'en',
        synced: true,
        line: [
          { start: 1000, value: 'Hello world' },
          { start: 5500, value: 'Goodbye world' },
        ],
      },
      {
        lang: 'en',
        synced: false,
        line: [
          { value: 'Hello world' },
          { value: 'Goodbye world' },
        ],
      },
    ];
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({ lyricsList: { structuredLyrics } })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const result = await c.getLyricsBySongId('song-1');
    expect(result).not.toBeNull();
    expect(result!.synced).toBe(true);
    expect(result!.lines).toHaveLength(2);
    expect(result!.lines[0]).toEqual({ startMs: 1000, text: 'Hello world' });
    expect(result!.lines[1]).toEqual({ startMs: 5500, text: 'Goodbye world' });
  });

  it('getLyricsBySongId falls back to first unsynced entry when no synced entry exists', async () => {
    const structuredLyrics = [
      {
        lang: 'en',
        synced: false,
        line: [
          { value: 'Unsynced line one' },
          { value: 'Unsynced line two' },
        ],
      },
    ];
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({ lyricsList: { structuredLyrics } })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const result = await c.getLyricsBySongId('song-2');
    expect(result).not.toBeNull();
    expect(result!.synced).toBe(false);
    expect(result!.lines[0]).toEqual({ startMs: null, text: 'Unsynced line one' });
    expect(result!.lines[1]).toEqual({ startMs: null, text: 'Unsynced line two' });
  });

  it('getLyricsBySongId returns null when lyricsList.structuredLyrics is empty', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({ lyricsList: { structuredLyrics: [] } })))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const result = await c.getLyricsBySongId('song-3');
    expect(result).toBeNull();
  });

  it('getLyricsBySongId returns null when lyricsList is absent', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(okBody({})))
    ));
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    const result = await c.getLyricsBySongId('song-4');
    expect(result).toBeNull();
  });

  it('getLyricsBySongId sends getLyricsBySongId endpoint with id param', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(okBody({ lyricsList: {} })))
    );
    vi.stubGlobal('fetch', fetchMock);
    const c = new SubsonicClient('http://nav:4533', 'p', 'pw');
    await c.getLyricsBySongId('track-42');
    const url = new URL((fetchMock.mock.calls[0] as unknown[])[0] as string);
    expect(url.pathname).toBe('/rest/getLyricsBySongId');
    expect(url.searchParams.get('id')).toBe('track-42');
  });
});
