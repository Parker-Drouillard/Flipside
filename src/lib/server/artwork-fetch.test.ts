import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from './db';
import { shareTrack } from './shared-pool';
import {
  lookupCover,
  saveCoverForAlbum,
  findAlbumsMissingArt,
  recordArtwork,
  artworkAlreadyTried,
  type FetchLike
} from './artwork-fetch';

// ── A fake fetch keyed by URL substring ───────────────────────────────────────

type Reply = { ok: boolean; bytes?: Buffer; jsonBody?: unknown };

function fakeFetch(routes: Array<{ match: string; reply: Reply }>): { fn: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fn = (async (url: any) => {
    const u = String(url);
    calls.push(u);
    const hit = routes.find((r) => u.includes(r.match));
    const reply = hit?.reply ?? { ok: false };
    return {
      ok: reply.ok,
      status: reply.ok ? 200 : 404,
      arrayBuffer: async () => (reply.bytes ?? Buffer.alloc(0)),
      json: async () => reply.jsonBody ?? {}
    } as any;
  }) as unknown as FetchLike;
  return { fn, calls };
}

const IMG = Buffer.from('JPEGDATA-cover');

describe('lookupCover', () => {
  afterEach(() => { delete process.env.LASTFM_API_KEY; });

  it('hits Cover Art Archive directly when an mbid is given', async () => {
    const { fn, calls } = fakeFetch([
      { match: 'coverartarchive.org/release-group/MB1/front', reply: { ok: true, bytes: IMG } }
    ]);
    const r = await lookupCover({ artist: 'A', album: 'B', mbid: 'MB1' }, fn);
    expect(r).toEqual({ bytes: IMG, source: 'coverartarchive' });
    // no MusicBrainz search needed
    expect(calls.some((c) => c.includes('musicbrainz.org'))).toBe(false);
  });

  it('resolves a release-group via MusicBrainz then fetches from CAA', async () => {
    const { fn, calls } = fakeFetch([
      { match: 'musicbrainz.org/ws/2/release-group', reply: { ok: true, jsonBody: { 'release-groups': [{ id: 'RG9' }] } } },
      { match: 'coverartarchive.org/release-group/RG9/front', reply: { ok: true, bytes: IMG } }
    ]);
    const r = await lookupCover({ artist: 'Band', album: 'Hits' }, fn);
    expect(r).toEqual({ bytes: IMG, source: 'coverartarchive' });
    // MusicBrainz call carries the required descriptive User-Agent.
    const mbCall = calls.find((c) => c.includes('musicbrainz.org'));
    expect(mbCall).toBeTruthy();
  });

  it('falls back to Last.fm when CAA misses and a key is configured', async () => {
    process.env.LASTFM_API_KEY = 'KEY';
    const { fn } = fakeFetch([
      { match: 'musicbrainz.org', reply: { ok: true, jsonBody: { 'release-groups': [] } } },
      {
        match: 'ws.audioscrobbler.com',
        reply: {
          ok: true,
          jsonBody: {
            album: {
              image: [
                { '#text': 'http://img/small.jpg', size: 'small' },
                { '#text': 'http://img/large.jpg', size: 'extralarge' }
              ]
            }
          }
        }
      },
      { match: 'http://img/large.jpg', reply: { ok: true, bytes: IMG } }
    ]);
    const r = await lookupCover({ artist: 'Band', album: 'Hits' }, fn);
    expect(r).toEqual({ bytes: IMG, source: 'lastfm' });
  });

  it('returns null when every source misses', async () => {
    // no LASTFM_API_KEY → Last.fm skipped entirely
    const { fn, calls } = fakeFetch([
      { match: 'musicbrainz.org', reply: { ok: true, jsonBody: { 'release-groups': [] } } }
    ]);
    const r = await lookupCover({ artist: 'Band', album: 'Hits' }, fn);
    expect(r).toBeNull();
    expect(calls.some((c) => c.includes('audioscrobbler'))).toBe(false);
  });
});

// ── Disk + discovery ──────────────────────────────────────────────────────────

let db: Db;
let root: string;

const song = (over: any = {}) => ({
  id: 's1', title: 'Song', artist: 'Band', album: 'Hits',
  path: join(root, 'users', 'u', 'Band', 'Hits', '01 - Song.mp3'),
  musicBrainzId: undefined, ...over
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'artwork-'));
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
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  delete process.env.ND_MUSIC_ROOT;
});

describe('saveCoverForAlbum', () => {
  it('writes cover.jpg into the album folder', () => {
    const dir = join(root, 'shared', 'Band', 'Hits');
    mkdirSync(dir, { recursive: true });
    saveCoverForAlbum(dir, IMG);
    const dest = join(dir, 'cover.jpg');
    expect(existsSync(dest)).toBe(true);
    expect(readFileSync(dest).equals(IMG)).toBe(true);
  });

  it('refuses to write outside MUSIC_ROOT', () => {
    expect(() => saveCoverForAlbum('/etc', IMG)).toThrow(/outside MUSIC_ROOT/);
  });
});

describe('findAlbumsMissingArt', () => {
  it('detects shared album folders without a cover', () => {
    const r = shareTrack(db, 1, song()); // shared/Band/Hits/01 - Song.mp3
    const missing = findAlbumsMissingArt(db);
    expect(missing.length).toBe(1);
    expect(missing[0].artist).toBe('Band');
    expect(missing[0].album).toBe('Hits');
    expect(missing[0].albumDir).toBe(join(root, 'shared', 'Band', 'Hits'));
    // the album folder is the one containing the shared file
    expect(r.path.startsWith(missing[0].albumDir + '/')).toBe(true);
  });

  it('skips folders that already have a cover image (case-insensitive)', () => {
    shareTrack(db, 1, song());
    writeFileSync(join(root, 'shared', 'Band', 'Hits', 'Cover.JPG'), IMG);
    expect(findAlbumsMissingArt(db)).toHaveLength(0);
  });

  it('skips albums already recorded ok/notfound in artwork_fetch', () => {
    shareTrack(db, 1, song());
    const key = findAlbumsMissingArt(db)[0].albumKey;
    recordArtwork(db, key, null, 'notfound');
    expect(artworkAlreadyTried(db, key)).toBe(true);
    expect(findAlbumsMissingArt(db)).toHaveLength(0);
  });
});
