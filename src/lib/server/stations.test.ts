import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from './db';
import {
  createStation, listStations, getStation, updateStation, deleteStation,
  recordFeedback, listFeedback, retractFeedback, stationVotes, type FeedbackInput
} from './stations';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
  db.prepare(`INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u','h','u','e')`).run();
  db.prepare(`INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('v','h','v','e')`).run();
});

const fb = (over: Partial<FeedbackInput> = {}): FeedbackInput => ({
  trackId: 't1', action: 'like', mbid: null,
  artist: 'A', title: 'T', album: 'Al', genre: 'Rock', year: null, ...over
});

describe('stations CRUD', () => {
  it('creates, lists, gets, updates, deletes', () => {
    const id = createStation(db, 1, 'Happy');
    expect(listStations(db, 1).map((s) => s.name)).toEqual(['Happy']);
    expect(getStation(db, 1, id)?.temperature).toBeCloseTo(0.35);
    updateStation(db, 1, id, { name: 'Happier', temperature: 0.8 });
    expect(getStation(db, 1, id)?.name).toBe('Happier');
    deleteStation(db, 1, id);
    expect(listStations(db, 1)).toEqual([]);
  });

  it('scopes by owner', () => {
    const id = createStation(db, 1, 'Mine');
    expect(getStation(db, 2, id)).toBeUndefined();
    expect(listStations(db, 2)).toEqual([]);
    deleteStation(db, 2, id); // no-op for non-owner
    expect(getStation(db, 1, id)).toBeDefined();
  });

  it('clamps temperature to [0.05, 2]', () => {
    const id = createStation(db, 1, 'S');
    updateStation(db, 1, id, { temperature: 99 });
    expect(getStation(db, 1, id)?.temperature).toBe(2);
    updateStation(db, 1, id, { temperature: 0 });
    expect(getStation(db, 1, id)?.temperature).toBe(0.05);
  });
});

describe('feedback', () => {
  it('records and lists feedback for a station only', () => {
    const a = createStation(db, 1, 'A');
    const b = createStation(db, 1, 'B');
    recordFeedback(db, 1, a, fb());
    recordFeedback(db, 1, a, fb({ trackId: 't2', action: 'dislike' }));
    recordFeedback(db, 1, b, fb({ trackId: 't3' }));
    const rows = listFeedback(db, a);
    expect(rows.length).toBe(2);
    expect(rows.map((r) => r.track_id).sort()).toEqual(['t1', 't2']);
  });

  it('rejects feedback to a station the user does not own', () => {
    const a = createStation(db, 1, 'A');
    expect(() => recordFeedback(db, 2, a, fb())).toThrow(/not found/i);
  });

  it('rejects invalid actions at the db layer', () => {
    const a = createStation(db, 1, 'A');
    expect(() => recordFeedback(db, 1, a, fb({ action: 'love' as any }))).toThrow();
  });
});

describe('retractFeedback', () => {
  it('removes only the newest matching row and returns true', () => {
    const a = createStation(db, 1, 'A');
    recordFeedback(db, 1, a, fb({ trackId: 't1', action: 'like' }));
    recordFeedback(db, 1, a, fb({ trackId: 't1', action: 'like' }));
    const removed = retractFeedback(db, 1, a, 't1', 'like');
    expect(removed).toBe(true);
    // Only one row should remain (the older one)
    const rows = listFeedback(db, a);
    expect(rows.filter((r) => r.track_id === 't1' && r.action === 'like').length).toBe(1);
  });

  it('does not remove rows for a different action', () => {
    const a = createStation(db, 1, 'A');
    recordFeedback(db, 1, a, fb({ trackId: 't1', action: 'like' }));
    const removed = retractFeedback(db, 1, a, 't1', 'dislike');
    expect(removed).toBe(false);
    expect(listFeedback(db, a).length).toBe(1);
  });

  it('returns false when no matching vote exists', () => {
    const a = createStation(db, 1, 'A');
    const removed = retractFeedback(db, 1, a, 't1', 'like');
    expect(removed).toBe(false);
  });

  it('throws when the station does not belong to the user', () => {
    const a = createStation(db, 1, 'A');
    recordFeedback(db, 1, a, fb({ trackId: 't1', action: 'like' }));
    expect(() => retractFeedback(db, 2, a, 't1', 'like')).toThrow(/not found/i);
  });
});

describe('stationVotes', () => {
  it('aggregates likes and dislikes per track', () => {
    const a = createStation(db, 1, 'A');
    recordFeedback(db, 1, a, fb({ trackId: 't1', action: 'like' }));
    recordFeedback(db, 1, a, fb({ trackId: 't1', action: 'like' }));
    recordFeedback(db, 1, a, fb({ trackId: 't2', action: 'dislike', title: 'T2' }));
    const rows = stationVotes(db, 1, a);
    const t1 = rows.find((r) => r.track_id === 't1');
    const t2 = rows.find((r) => r.track_id === 't2');
    expect(t1?.likes).toBe(2);
    expect(t1?.dislikes).toBe(0);
    expect(t2?.likes).toBe(0);
    expect(t2?.dislikes).toBe(1);
  });

  it('does not include served/skip/completed rows', () => {
    const a = createStation(db, 1, 'A');
    recordFeedback(db, 1, a, fb({ trackId: 't1', action: 'served' }));
    recordFeedback(db, 1, a, fb({ trackId: 't2', action: 'skip' }));
    recordFeedback(db, 1, a, fb({ trackId: 't3', action: 'completed' }));
    const rows = stationVotes(db, 1, a);
    expect(rows.length).toBe(0);
  });

  it('throws for non-owner', () => {
    const a = createStation(db, 1, 'A');
    expect(() => stationVotes(db, 2, a)).toThrow(/not found/i);
  });

  it('orders by likes desc, dislikes asc, title', () => {
    const a = createStation(db, 1, 'A');
    // t3: 1 like  -- highest likes
    recordFeedback(db, 1, a, fb({ trackId: 't3', action: 'like', title: 'C' }));
    // t1: 0 likes, 1 dislike, title 'A'
    recordFeedback(db, 1, a, fb({ trackId: 't1', action: 'dislike', title: 'A' }));
    // t2: 0 likes, 2 dislikes, title 'B'
    recordFeedback(db, 1, a, fb({ trackId: 't2', action: 'dislike', title: 'B' }));
    recordFeedback(db, 1, a, fb({ trackId: 't2', action: 'dislike', title: 'B' }));
    const rows = stationVotes(db, 1, a);
    expect(rows.map((r) => r.track_id)).toEqual(['t3', 't1', 't2']);
  });
});
