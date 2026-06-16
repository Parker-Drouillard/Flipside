import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from './db';
import { recordPlay } from './plays';

let db: Db;

beforeEach(() => {
  db = openDb(':memory:');
  db.prepare(
    `INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('alice','h','alice','e')`
  ).run();
});

describe('recordPlay', () => {
  it('inserts a play_events row from a resolved song', () => {
    recordPlay(db, 1, {
      id: 't1', artist: 'A', title: 'T', album: 'Al', genre: 'Jazz', year: 2001,
      duration: 180, musicBrainzId: 'mb1'
    } as any, 'library');

    const row = db.prepare('SELECT * FROM play_events').get() as any;
    expect(row).toMatchObject({
      user_id: 1, track_id: 't1', mbid: 'mb1', artist: 'A', title: 'T',
      album: 'Al', genre: 'Jazz', year: 2001, duration_sec: 180, source: 'library'
    });
    expect(row.played_at).toBeTruthy();
  });

  it('tolerates a sparse song (only an id) and a missing source', () => {
    recordPlay(db, 1, { id: 't2', title: 'X' } as any, undefined);
    const row = db.prepare('SELECT * FROM play_events').get() as any;
    expect(row).toMatchObject({ user_id: 1, track_id: 't2', title: 'X' });
    expect(row.genre).toBeNull();
    expect(row.source).toBeNull();
  });
});
