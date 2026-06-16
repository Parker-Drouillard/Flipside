import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from './db';
import { createStation, recordFeedback, listFeedback } from './stations';
import { nextTrack, type SongSource } from './engine';
import type { SubsonicSong } from './subsonic';

let db: Db;
let stationId: number;
beforeEach(() => {
  db = openDb(':memory:');
  db.prepare(`INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u','h','u','e')`).run();
  stationId = createStation(db, 1, 'Test');
});

const song = (id: string, artist = `artist-${id}`): SubsonicSong => ({
  id, title: `title-${id}`, artist, album: 'al', genre: 'Rock', duration: 100, coverArt: id
});

const source = (songs: SubsonicSong[]): SongSource => ({
  getRandomSongs: async () => songs,
  getSong: async (id) => songs.find((s) => s.id === id) ?? song(id)
});

function lcg(seed: number) {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

describe('nextTrack', () => {
  it('serves a track from the pool and records a served event', async () => {
    const pick = await nextTrack(db, 1, stationId, source([song('a'), song('b')]), lcg(1));
    expect(['a', 'b']).toContain(pick!.id);
    const served = listFeedback(db, stationId).filter((r) => r.action === 'served');
    expect(served.length).toBe(1);
    expect(served[0].track_id).toBe(pick!.id);
    expect(served[0].genre).toBe('Rock');
  });

  it('respects the no-repeat window across calls', async () => {
    const pool = [song('a'), song('b'), song('c')];
    const seen = new Set<string>();
    for (let i = 0; i < 3; i++) seen.add((await nextTrack(db, 1, stationId, source(pool), lcg(i + 1)))!.id);
    expect(seen.size).toBe(3); // 3 distinct tracks despite a 3-song pool
  });

  it('biases toward liked tracks', async () => {
    // Down-temper the station for a strong signal.
    db.prepare('UPDATE stations SET temperature = 0.1 WHERE id = ?').run(stationId);
    const pool = [song('fav'), ...Array.from({ length: 9 }, (_, i) => song(`x${i}`))];
    for (let i = 0; i < 8; i++)
      recordFeedback(db, 1, stationId, { trackId: 'fav', action: 'like', mbid: null, artist: 'artist-fav', title: 't', album: 'al', genre: 'Rock', year: null });
    let hits = 0;
    // Shared rng is deliberate: one continuous LCG stream avoids per-iteration near-zero first draws.
    const rng = lcg(12345);
    for (let i = 0; i < 60; i++) {
      db.prepare("DELETE FROM station_feedback WHERE action = 'served'").run(); // isolate bias from no-repeat
      if ((await nextTrack(db, 1, stationId, source(pool), rng))!.id === 'fav') hits++;
    }
    expect(hits).toBeGreaterThan(15); // ≫ uniform 6/60; fav has 8 likes → score≈0.9, T=0.1 → weight dominates
  });

  it('never serves a banned track', async () => {
    const pool = [song('bad'), song('ok')];
    for (let i = 0; i < 3; i++)
      recordFeedback(db, 1, stationId, { trackId: 'bad', action: 'dislike', mbid: null, artist: 'artist-bad', title: 't', album: 'al', genre: 'Rock', year: null });
    for (let i = 0; i < 30; i++) {
      db.prepare("DELETE FROM station_feedback WHERE action = 'served'").run();
      expect((await nextTrack(db, 1, stationId, source(pool), lcg(i + 1)))!.id).toBe('ok');
    }
  });

  it('returns null for an unknown station', async () => {
    expect(await nextTrack(db, 1, 999, source([song('a')]), lcg(1))).toBeNull();
  });

  it('merges liked tracks missing from the random sample into the pool', async () => {
    db.prepare('UPDATE stations SET temperature = 0.05 WHERE id = ?').run(stationId);
    for (let i = 0; i < 8; i++)
      recordFeedback(db, 1, stationId, { trackId: 'fav', action: 'like', mbid: null, artist: 'Fav Artist', title: 't', album: 'al', genre: 'Rock', year: null });
    // Random sample does NOT contain 'fav'; getSong can fetch it.
    const sample = Array.from({ length: 5 }, (_, i) => song(`x${i}`));
    const src: SongSource = { getRandomSongs: async () => sample, getSong: async (id) => song(id, 'Fav Artist') };
    let found = false;
    // Shared rng is deliberate: one continuous LCG stream avoids per-iteration near-zero first draws.
    const rng = lcg(12345);
    for (let i = 0; i < 30 && !found; i++) {
      db.prepare("DELETE FROM station_feedback WHERE action = 'served'").run();
      // fav has 8 likes → score≈0.9, T=0.05 → fav weight dominates; found should be true within 30 draws.
      found = (await nextTrack(db, 1, stationId, src, rng))!.id === 'fav';
    }
    expect(found).toBe(true);
  });
});
