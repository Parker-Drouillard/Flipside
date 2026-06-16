# Phase 2: Adaptive Stations + Glass Theme — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Per-station adaptive playlists — endless queues that learn from per-station like/dislike feedback — plus the project's glass dark design language applied across the whole PWA (spec §3a, §4).

**Architecture:** Three pure server modules (scoring, selection, orchestration) over two new SQLite tables (`stations`, `station_feedback`); scores are computed on demand from append-only feedback (the spec's `station_scores` cache is deliberately deferred — recompute is <10 ms at this scale and stays trivially "rebuildable"). The player store gains a *station mode* that pulls the next track from the engine as the queue runs dry. UI: a stations page, thumbs in the player while a station plays, and a centralized glass theme (CSS custom properties + monochrome SVG icons) replacing Phase 1's inline styles and emoji glyphs.

**Tech Stack:** unchanged (SvelteKit 2/Svelte 5, TypeScript, better-sqlite3, Vitest).

**Conventions (in addition to Phase 1's):**
- Scoring/selection are pure functions with injected randomness/clock — fully deterministic tests.
- Feedback actions: `'like' | 'dislike' | 'skip' | 'completed' | 'served'`. Explicit (like/dislike) dominates passive (skip/completed); `served` is the play-history marker written by the engine itself.
- Track identity: feedback rows snapshot `track_id` plus `mbid` (when Navidrome provides `musicBrainzId`) and `artist/title/album/genre` tags, per spec §3.

---

### Task 1: Schema — stations & station_feedback

**Files:**
- Modify: `src/lib/server/db.ts` (append to SCHEMA)
- Test: `src/lib/server/db.test.ts` (add cases)

- [ ] **Step 1: Add failing tests** to `src/lib/server/db.test.ts`:

```ts
  it('creates stations and station_feedback tables', () => {
    const db = openDb(':memory:');
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r: any) => r.name);
    expect(tables).toContain('stations');
    expect(tables).toContain('station_feedback');
  });

  it('cascades station deletion to its feedback', () => {
    const db = openDb(':memory:');
    db.prepare(`INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u','h','u','e')`).run();
    db.prepare(`INSERT INTO stations (user_id, name) VALUES (1, 'Happy')`).run();
    db.prepare(`INSERT INTO station_feedback (station_id, user_id, track_id, action) VALUES (1, 1, 't1', 'like')`).run();
    db.prepare('DELETE FROM stations WHERE id = 1').run();
    expect(db.prepare('SELECT COUNT(*) c FROM station_feedback').get()).toEqual({ c: 0 });
  });
```

- [ ] **Step 2:** `npm test -- db.test` → the two new tests FAIL (no such table).

- [ ] **Step 3: Append to SCHEMA** in `src/lib/server/db.ts` (inside the same template string, after the sessions index):

```sql
CREATE TABLE IF NOT EXISTS stations (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  temperature REAL NOT NULL DEFAULT 0.35,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS station_feedback (
  id INTEGER PRIMARY KEY,
  station_id INTEGER NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL,
  mbid TEXT,
  artist TEXT,
  title TEXT,
  album TEXT,
  genre TEXT,
  action TEXT NOT NULL CHECK (action IN ('like','dislike','skip','completed','served')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_feedback_station ON station_feedback(station_id, created_at);
```

- [ ] **Step 4:** `npm test -- db.test` → 4 passed (2 old + 2 new).
- [ ] **Step 5: Commit** — `feat: stations and station_feedback schema`

---

### Task 2: Stations data module

**Files:**
- Create: `src/lib/server/stations.ts`
- Test: `src/lib/server/stations.test.ts`

- [ ] **Step 1: Failing test** — `src/lib/server/stations.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from './db';
import {
  createStation, listStations, getStation, updateStation, deleteStation,
  recordFeedback, listFeedback, type FeedbackInput
} from './stations';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
  db.prepare(`INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('u','h','u','e')`).run();
  db.prepare(`INSERT INTO users (username, password_hash, nav_user, nav_password_enc) VALUES ('v','h','v','e')`).run();
});

const fb = (over: Partial<FeedbackInput> = {}): FeedbackInput => ({
  trackId: 't1', action: 'like', mbid: null,
  artist: 'A', title: 'T', album: 'Al', genre: 'Rock', ...over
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
```

- [ ] **Step 2:** `npm test -- stations.test` → FAIL (module not found).

- [ ] **Step 3: Implementation** — `src/lib/server/stations.ts`:

```ts
import type { Db } from './db';

export interface Station {
  id: number;
  user_id: number;
  name: string;
  temperature: number;
  active: number;
  created_at: string;
}

export type FeedbackAction = 'like' | 'dislike' | 'skip' | 'completed' | 'served';

export interface FeedbackInput {
  trackId: string;
  action: FeedbackAction;
  mbid: string | null;
  artist: string | null;
  title: string | null;
  album: string | null;
  genre: string | null;
}

export interface FeedbackRow {
  id: number;
  station_id: number;
  user_id: number;
  track_id: string;
  mbid: string | null;
  artist: string | null;
  title: string | null;
  album: string | null;
  genre: string | null;
  action: FeedbackAction;
  created_at: string;
}

const clampTemp = (t: number) => Math.min(2, Math.max(0.05, t));

export function createStation(db: Db, userId: number, name: string): number {
  const r = db.prepare('INSERT INTO stations (user_id, name) VALUES (?, ?)').run(userId, name);
  return Number(r.lastInsertRowid);
}

export function listStations(db: Db, userId: number): Station[] {
  return db
    .prepare('SELECT * FROM stations WHERE user_id = ? AND active = 1 ORDER BY created_at DESC, id DESC')
    .all(userId) as Station[];
}

export function getStation(db: Db, userId: number, id: number): Station | undefined {
  return db
    .prepare('SELECT * FROM stations WHERE id = ? AND user_id = ? AND active = 1')
    .get(id, userId) as Station | undefined;
}

export function updateStation(
  db: Db, userId: number, id: number,
  patch: { name?: string; temperature?: number }
): void {
  const st = getStation(db, userId, id);
  if (!st) return;
  db.prepare('UPDATE stations SET name = ?, temperature = ? WHERE id = ?').run(
    patch.name ?? st.name,
    patch.temperature != null ? clampTemp(patch.temperature) : st.temperature,
    id
  );
}

export function deleteStation(db: Db, userId: number, id: number): void {
  db.prepare('DELETE FROM stations WHERE id = ? AND user_id = ?').run(id, userId);
}

export function recordFeedback(db: Db, userId: number, stationId: number, f: FeedbackInput): void {
  if (!getStation(db, userId, stationId)) throw new Error('station not found');
  db.prepare(
    `INSERT INTO station_feedback (station_id, user_id, track_id, mbid, artist, title, album, genre, action)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(stationId, userId, f.trackId, f.mbid, f.artist, f.title, f.album, f.genre, f.action);
}

export function listFeedback(db: Db, stationId: number): FeedbackRow[] {
  return db
    .prepare('SELECT * FROM station_feedback WHERE station_id = ? ORDER BY created_at, id')
    .all(stationId) as FeedbackRow[];
}
```

- [ ] **Step 4:** `npm test -- stations.test` → 6 passed.
- [ ] **Step 5: Commit** — `feat: stations data module with owner-scoped CRUD and feedback`

---

### Task 3: Scoring engine (pure)

Beta-mean scores with recency decay, plus artist/genre aggregates for generalization (spec §4).

**Files:**
- Create: `src/lib/server/scoring.ts`
- Test: `src/lib/server/scoring.test.ts`

- [ ] **Step 1: Failing test** — `src/lib/server/scoring.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { computeScores, effectiveScore, type FeedbackEvent } from './scoring';

const NOW = Date.parse('2026-06-10T00:00:00Z');
const days = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

const ev = (over: Partial<FeedbackEvent>): FeedbackEvent => ({
  trackId: 't1', action: 'like', artist: 'A', genre: 'Rock', createdAt: days(0), ...over
});

describe('computeScores', () => {
  it('unrated tracks are neutral 0.5', () => {
    const s = computeScores([], NOW);
    expect(effectiveScore({ id: 'x', artist: 'Z', genre: null }, s)).toBeCloseTo(0.5);
  });

  it('likes raise, dislikes lower, score stays in (0,1)', () => {
    const s = computeScores([ev({}), ev({}), ev({ trackId: 't2', action: 'dislike' })], NOW);
    const t1 = s.tracks.get('t1')!;
    const t2 = s.tracks.get('t2')!;
    expect(t1.score).toBeGreaterThan(0.5);
    expect(t2.score).toBeLessThan(0.5);
    expect(t1.score).toBeLessThan(1);
    expect(t2.score).toBeGreaterThan(0);
  });

  it('explicit votes dominate passive signals', () => {
    const passive = computeScores(
      Array.from({ length: 5 }, (_, i) => ev({ trackId: 'p', action: 'completed', createdAt: days(i) })),
      NOW
    ).tracks.get('p')!;
    const explicit = computeScores([ev({ trackId: 'e', action: 'like' })], NOW).tracks.get('e')!;
    expect(explicit.score).toBeGreaterThan(passive.score);
  });

  it('old feedback decays toward neutral', () => {
    const fresh = computeScores([ev({})], NOW).tracks.get('t1')!;
    const stale = computeScores([ev({ createdAt: days(360) })], NOW).tracks.get('t1')!;
    expect(stale.score).toBeLessThan(fresh.score);
    expect(stale.score).toBeGreaterThan(0.5);
  });

  it('confidence grows with evidence', () => {
    const one = computeScores([ev({})], NOW).tracks.get('t1')!;
    const ten = computeScores(Array.from({ length: 10 }, () => ev({})), NOW).tracks.get('t1')!;
    expect(ten.confidence).toBeGreaterThan(one.confidence);
  });

  it('flags ban after 3+ raw dislikes with low score', () => {
    const s = computeScores(Array.from({ length: 3 }, () => ev({ action: 'dislike' })), NOW);
    expect(s.tracks.get('t1')!.banned).toBe(true);
  });

  it('served events do not affect score', () => {
    const s = computeScores(Array.from({ length: 20 }, () => ev({ action: 'served' })), NOW);
    expect(s.tracks.get('t1')?.score ?? 0.5).toBeCloseTo(0.5);
  });

  it('aggregates artist and genre scores', () => {
    const s = computeScores([ev({}), ev({ trackId: 't2', artist: 'A' })], NOW);
    expect(s.artists.get('a')!.score).toBeGreaterThan(0.5); // keys lowercased
    expect(s.genres.get('rock')!.score).toBeGreaterThan(0.5);
  });
});

describe('effectiveScore generalization', () => {
  it('pulls unrated tracks toward their artist score at reduced strength', () => {
    const s = computeScores(Array.from({ length: 6 }, (_, i) => ev({ trackId: `t${i}`, artist: 'A' })), NOW);
    const sameArtist = effectiveScore({ id: 'new', artist: 'A', genre: null }, s);
    const stranger = effectiveScore({ id: 'new2', artist: 'Z', genre: null }, s);
    expect(sameArtist).toBeGreaterThan(stranger);
    expect(sameArtist).toBeLessThan(s.tracks.get('t0')!.score); // reduced strength, not full
  });

  it('genre influence is weaker than artist influence', () => {
    const s = computeScores(Array.from({ length: 6 }, (_, i) => ev({ trackId: `t${i}`, artist: 'A', genre: 'Rock' })), NOW);
    const viaArtist = effectiveScore({ id: 'x', artist: 'A', genre: null }, s);
    const viaGenre = effectiveScore({ id: 'y', artist: 'Z', genre: 'Rock' }, s);
    expect(viaArtist).toBeGreaterThan(viaGenre);
    expect(viaGenre).toBeGreaterThan(0.5);
  });

  it('a rated track uses its own score, not propagation', () => {
    const s = computeScores([ev({ trackId: 'bad', action: 'dislike', artist: 'A' }), ...Array.from({ length: 6 }, (_, i) => ev({ trackId: `t${i}`, artist: 'A' }))], NOW);
    expect(effectiveScore({ id: 'bad', artist: 'A', genre: null }, s)).toBeLessThan(0.5);
  });
});
```

- [ ] **Step 2:** `npm test -- scoring.test` → FAIL (module not found).

- [ ] **Step 3: Implementation** — `src/lib/server/scoring.ts`:

```ts
/**
 * Pure scoring math for stations (spec §4).
 * Score = Beta-mean of recency-weighted positive/negative evidence:
 *   score = (pos + 1) / (pos + neg + 2)        — neutral 0.5 with no evidence
 *   confidence = (pos + neg) / (pos + neg + 2) — 0 with no evidence, → 1 with much
 * Event weights (explicit dominates passive): like 1.0, dislike 1.0 (negative),
 * completed 0.1, skip 0.15 (negative), served 0 (history only).
 * Recency: each event's weight is halved every HALF_LIFE_DAYS.
 */
export interface FeedbackEvent {
  trackId: string;
  action: 'like' | 'dislike' | 'skip' | 'completed' | 'served';
  artist: string | null;
  genre: string | null;
  createdAt: string; // ISO or sqlite datetime (UTC)
}

export interface TrackScore {
  score: number;
  confidence: number;
  banned: boolean;
}

export interface Aggregate {
  score: number;
  confidence: number;
}

export interface StationScores {
  tracks: Map<string, TrackScore>;
  artists: Map<string, Aggregate>;
  genres: Map<string, Aggregate>;
}

const HALF_LIFE_DAYS = 90;
const WEIGHTS: Record<FeedbackEvent['action'], number> = {
  like: 1.0, dislike: -1.0, completed: 0.1, skip: -0.15, served: 0
};
const BAN_DISLIKES = 3;
const BAN_SCORE = 0.25;
const ARTIST_STRENGTH = 0.5;
const GENRE_STRENGTH = 0.25;

function parseUtc(s: string): number {
  // sqlite datetime('now') lacks a timezone suffix; treat as UTC.
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
}

interface Tally { pos: number; neg: number; rawDislikes: number; artist: string | null; genre: string | null; }

export function computeScores(events: FeedbackEvent[], nowMs: number): StationScores {
  const tallies = new Map<string, Tally>();
  for (const e of events) {
    const w = WEIGHTS[e.action];
    if (w === 0) continue;
    const ageDays = Math.max(0, (nowMs - parseUtc(e.createdAt)) / 86_400_000);
    const decayed = Math.abs(w) * Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
    let t = tallies.get(e.trackId);
    if (!t) tallies.set(e.trackId, (t = { pos: 0, neg: 0, rawDislikes: 0, artist: e.artist, genre: e.genre }));
    if (w > 0) t.pos += decayed; else t.neg += decayed;
    if (e.action === 'dislike') t.rawDislikes += 1;
    t.artist = e.artist ?? t.artist;
    t.genre = e.genre ?? t.genre;
  }

  const tracks = new Map<string, TrackScore>();
  const artistAcc = new Map<string, { sum: number; weight: number }>();
  const genreAcc = new Map<string, { sum: number; weight: number }>();
  for (const [id, t] of tallies) {
    const score = (t.pos + 1) / (t.pos + t.neg + 2);
    const confidence = (t.pos + t.neg) / (t.pos + t.neg + 2);
    const banned = t.rawDislikes >= BAN_DISLIKES && score < BAN_SCORE;
    tracks.set(id, { score, confidence, banned });
    for (const [key, acc] of [
      [t.artist?.trim().toLowerCase(), artistAcc],
      [t.genre?.trim().toLowerCase(), genreAcc]
    ] as const) {
      if (!key) continue;
      const a = acc.get(key) ?? { sum: 0, weight: 0 };
      a.sum += score * confidence;
      a.weight += confidence;
      acc.set(key, a);
    }
  }

  const finalize = (acc: Map<string, { sum: number; weight: number }>): Map<string, Aggregate> => {
    const out = new Map<string, Aggregate>();
    for (const [k, a] of acc) {
      if (a.weight <= 0) continue;
      out.set(k, { score: a.sum / a.weight, confidence: a.weight / (a.weight + 1) });
    }
    return out;
  };

  return { tracks, artists: finalize(artistAcc), genres: finalize(genreAcc) };
}

/** Effective score for selection: own score if rated, else neutral pulled toward artist/genre aggregates. */
export function effectiveScore(
  song: { id: string; artist: string | null; genre: string | null },
  s: StationScores
): number {
  const own = s.tracks.get(song.id);
  if (own) return own.score;
  let score = 0.5;
  const a = song.artist ? s.artists.get(song.artist.trim().toLowerCase()) : undefined;
  if (a) score += (a.score - 0.5) * ARTIST_STRENGTH * a.confidence;
  const g = song.genre ? s.genres.get(song.genre.trim().toLowerCase()) : undefined;
  if (g) score += (g.score - 0.5) * GENRE_STRENGTH * g.confidence;
  return Math.min(0.99, Math.max(0.01, score));
}

export function isBanned(trackId: string, s: StationScores): boolean {
  return s.tracks.get(trackId)?.banned ?? false;
}
```

- [ ] **Step 4:** `npm test -- scoring.test` → 11 passed.
- [ ] **Step 5: Commit** — `feat: recency-weighted beta scoring with artist/genre generalization`

---

### Task 4: Selector (pure)

Temperature-controlled weighted sampling with guardrails: no-repeat window, artist spacing, probability floor, ban exclusion (spec §4).

**Files:**
- Create: `src/lib/server/selector.ts`
- Test: `src/lib/server/selector.test.ts`

- [ ] **Step 1: Failing test** — `src/lib/server/selector.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { pickNext, type Candidate } from './selector';

const c = (id: string, score = 0.5, artist = `art-${id}`): Candidate => ({ id, artist, effectiveScore: score, banned: false });

// Deterministic LCG for tests.
function lcg(seed: number) {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

describe('pickNext', () => {
  it('returns null with no eligible candidates', () => {
    expect(pickNext([], { temperature: 0.35, recentIds: new Set(), lastArtist: null, rng: lcg(1) })).toBeNull();
  });

  it('excludes recent tracks and banned tracks', () => {
    const cands = [c('a'), { ...c('b'), banned: true }, c('x')];
    for (let i = 0; i < 50; i++) {
      const pick = pickNext(cands, { temperature: 0.35, recentIds: new Set(['a']), lastArtist: null, rng: lcg(i + 1) })!;
      expect(pick.id).toBe('x');
    }
  });

  it('avoids back-to-back same artist when alternatives exist', () => {
    const cands = [c('a1', 0.9, 'Same'), c('b1', 0.5, 'Other')];
    for (let i = 0; i < 50; i++) {
      const pick = pickNext(cands, { temperature: 0.35, recentIds: new Set(), lastArtist: 'Same', rng: lcg(i + 1) })!;
      expect(pick.artist).toBe('Other');
    }
  });

  it('falls back to same artist when it is the only option', () => {
    const pick = pickNext([c('a1', 0.9, 'Same')], { temperature: 0.35, recentIds: new Set(), lastArtist: 'Same', rng: lcg(7) });
    expect(pick?.id).toBe('a1');
  });

  it('low temperature strongly prefers high scores', () => {
    const cands = [c('hi', 0.95), c('lo', 0.05)];
    // T=0.1: w_hi=e^9.5≈13360, w_lo floored to mean*0.05≈334 → p(hi)≈97.6%, E[hi]≈390/400.
    const rng = lcg(12345);
    let hi = 0;
    for (let i = 0; i < 400; i++) if (pickNext(cands, { temperature: 0.1, recentIds: new Set(), lastArtist: null, rng })!.id === 'hi') hi++;
    expect(hi).toBeGreaterThan(370);
  });

  it('high temperature approaches uniform', () => {
    const cands = [c('hi', 0.95), c('lo', 0.05)];
    // T=2: w_hi=e^0.475≈1.61, w_lo=e^0.025≈1.03 → p(hi)≈61%, E[hi]≈244/400, σ≈10.
    const rng = lcg(54321);
    let hi = 0;
    for (let i = 0; i < 400; i++) if (pickNext(cands, { temperature: 2, recentIds: new Set(), lastArtist: null, rng })!.id === 'hi') hi++;
    expect(hi).toBeGreaterThan(190);
    expect(hi).toBeLessThan(300);
  });

  it('probability floor keeps low-scored tracks surfacing (anti-loop)', () => {
    const cands = [c('hi', 0.95), ...Array.from({ length: 9 }, (_, i) => c(`lo${i}`, 0.05))];
    // T=0.1: w_hi≈13360, each lo floored to mean*0.05≈67, combined lo ≈ 602 → p(lo)≈4.3%, E[lo]≈26/600, σ≈5.
    const rng = lcg(99999);
    let lo = 0;
    for (let i = 0; i < 600; i++) if (pickNext(cands, { temperature: 0.1, recentIds: new Set(), lastArtist: null, rng })!.id !== 'hi') lo++;
    expect(lo).toBeGreaterThan(8);   // floor prevents extinction
    expect(lo).toBeLessThan(80);
  });
});
```

- [ ] **Step 2:** `npm test -- selector.test` → FAIL (module not found).

- [ ] **Step 3: Implementation** — `src/lib/server/selector.ts`:

```ts
/** Temperature-controlled weighted sampling with guardrails (spec §4). */
export interface Candidate {
  id: string;
  artist: string | null;
  effectiveScore: number; // 0..1
  banned: boolean;
}

export interface PickOpts {
  temperature: number;          // 0.05 (greedy) .. 2 (near-uniform)
  recentIds: Set<string>;       // no-repeat window (last ~30 served)
  lastArtist: string | null;    // artist spacing
  rng: () => number;            // injected for determinism
}

/** Floor: every eligible track keeps at least this fraction of the mean weight. */
const FLOOR_FRACTION = 0.05;

export function pickNext(candidates: Candidate[], opts: PickOpts): Candidate | null {
  let pool = candidates.filter((c) => !c.banned && !opts.recentIds.has(c.id));
  if (pool.length === 0) return null;

  const spaced = opts.lastArtist
    ? pool.filter((c) => (c.artist ?? '').trim().toLowerCase() !== opts.lastArtist!.trim().toLowerCase())
    : pool;
  if (spaced.length > 0) pool = spaced;

  const weights = pool.map((c) => Math.exp(c.effectiveScore / opts.temperature));
  const mean = weights.reduce((a, b) => a + b, 0) / weights.length;
  const floored = weights.map((w) => Math.max(w, mean * FLOOR_FRACTION));

  const total = floored.reduce((a, b) => a + b, 0);
  let roll = opts.rng() * total;
  for (let i = 0; i < pool.length; i++) {
    roll -= floored[i];
    if (roll <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}
```

- [ ] **Step 4:** `npm test -- selector.test` → 7 passed.
- [ ] **Step 5: Commit** — `feat: station track selector with temperature, floor, and spacing guardrails`

---

### Task 5: Subsonic client additions

The engine needs a candidate pool (random sample of the library) and the ability to fetch specific liked tracks by id.

**Files:**
- Modify: `src/lib/server/subsonic.ts`
- Test: `src/lib/server/subsonic.test.ts` (add cases)

- [ ] **Step 1: Add failing tests** to `src/lib/server/subsonic.test.ts` (inside the existing describe; reuse `okBody`):

```ts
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
```

Also extend `SubsonicSong` expectations: the interface must include optional `genre?: string` and `musicBrainzId?: string`.

- [ ] **Step 2:** `npm test -- subsonic.test` → the 2 new tests FAIL.

- [ ] **Step 3: Implement** in `src/lib/server/subsonic.ts`: add to the `SubsonicSong` interface:

```ts
  genre?: string;
  musicBrainzId?: string;
```

and add to `SubsonicClient`:

```ts
  /** Random sample of the library — the station candidate pool. Max 500 per Subsonic API. */
  async getRandomSongs(size = 300): Promise<SubsonicSong[]> {
    const body = await this.call('getRandomSongs', { size: String(Math.min(500, size)) });
    return body.randomSongs?.song ?? [];
  }

  async getSong(id: string): Promise<SubsonicSong> {
    return (await this.call('getSong', { id })).song;
  }
```

- [ ] **Step 4:** `npm test -- subsonic.test` → 7 passed (5 old + 2 new).
- [ ] **Step 5: Commit** — `feat: subsonic random-songs and single-song fetch for station pools`

---

### Task 6: Station engine orchestrator

Glues stations + scoring + selector + Subsonic into `nextTrack()` (spec §4 flow).

**Files:**
- Create: `src/lib/server/engine.ts`
- Test: `src/lib/server/engine.test.ts`

- [ ] **Step 1: Failing test** — `src/lib/server/engine.test.ts`:

```ts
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
      recordFeedback(db, 1, stationId, { trackId: 'fav', action: 'like', mbid: null, artist: 'artist-fav', title: 't', album: 'al', genre: 'Rock' });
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
      recordFeedback(db, 1, stationId, { trackId: 'bad', action: 'dislike', mbid: null, artist: 'artist-bad', title: 't', album: 'al', genre: 'Rock' });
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
      recordFeedback(db, 1, stationId, { trackId: 'fav', action: 'like', mbid: null, artist: 'Fav Artist', title: 't', album: 'al', genre: 'Rock' });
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
```

- [ ] **Step 2:** `npm test -- engine.test` → FAIL (module not found).

- [ ] **Step 3: Implementation** — `src/lib/server/engine.ts`:

```ts
import type { Db } from './db';
import type { SubsonicSong } from './subsonic';
import { getStation, listFeedback, recordFeedback } from './stations';
import { computeScores, effectiveScore, isBanned, type FeedbackEvent } from './scoring';
import { pickNext, type Candidate } from './selector';

/** Minimal Subsonic surface the engine needs — injected so tests run without a server. */
export interface SongSource {
  getRandomSongs(size?: number): Promise<SubsonicSong[]>;
  getSong(id: string): Promise<SubsonicSong>;
}

const NO_REPEAT_WINDOW = 30;
const POOL_SIZE = 300;
const MAX_KNOWN_FETCH = 40; // liked-but-unsampled tracks to pull in by id

export async function nextTrack(
  db: Db,
  userId: number,
  stationId: number,
  source: SongSource,
  rng: () => number = Math.random,
  nowMs: number = Date.now()
): Promise<SubsonicSong | null> {
  const station = getStation(db, userId, stationId);
  if (!station) return null;

  const feedback = listFeedback(db, stationId);
  const events: FeedbackEvent[] = feedback.map((r) => ({
    trackId: r.track_id, action: r.action, artist: r.artist, genre: r.genre, createdAt: r.created_at
  }));
  const scores = computeScores(events, nowMs);

  // Candidate pool: random library sample ∪ positively-rated tracks (so favorites
  // stay reachable even when the sample misses them).
  const sample = await source.getRandomSongs(POOL_SIZE);
  const byId = new Map(sample.map((s) => [s.id, s]));
  const wanted = [...scores.tracks.entries()]
    .filter(([id, t]) => t.score > 0.5 && !t.banned && !byId.has(id))
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, MAX_KNOWN_FETCH)
    .map(([id]) => id);
  const fetched = await Promise.allSettled(wanted.map((id) => source.getSong(id)));
  for (const f of fetched) if (f.status === 'fulfilled' && f.value?.id) byId.set(f.value.id, f.value);

  // History guardrails from 'served' events.
  const servedDesc = feedback.filter((r) => r.action === 'served').reverse();
  const recentIds = new Set(servedDesc.slice(0, NO_REPEAT_WINDOW).map((r) => r.track_id));
  const lastArtist = servedDesc[0]?.artist ?? null;

  const candidates: Candidate[] = [...byId.values()].map((s) => ({
    id: s.id,
    artist: s.artist ?? null,
    effectiveScore: effectiveScore({ id: s.id, artist: s.artist ?? null, genre: s.genre ?? null }, scores),
    banned: isBanned(s.id, scores)
  }));

  let pick = pickNext(candidates, { temperature: station.temperature, recentIds, lastArtist, rng });
  // Tiny-library fallback: if everything is inside the no-repeat window, relax it.
  if (!pick) pick = pickNext(candidates, { temperature: station.temperature, recentIds: new Set(), lastArtist: null, rng });
  if (!pick) return null;

  const song = byId.get(pick.id)!;
  recordFeedback(db, userId, stationId, {
    trackId: song.id,
    action: 'served',
    mbid: song.musicBrainzId ?? null,
    artist: song.artist ?? null,
    title: song.title ?? null,
    album: song.album ?? null,
    genre: song.genre ?? null
  });
  return song;
}
```

- [ ] **Step 4:** `npm test -- engine.test` → 6 passed.
- [ ] **Step 5: Commit** — `feat: station engine orchestrating scoring, sampling, and guardrails`

---

### Task 7: Stations API routes

**Files:**
- Create: `src/routes/api/stations/+server.ts`, `src/routes/api/stations/[id]/+server.ts`, `src/routes/api/stations/[id]/next/+server.ts`, `src/routes/api/stations/[id]/feedback/+server.ts`

- [ ] **Step 1:** `src/routes/api/stations/+server.ts` (list + create):

```ts
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { createStation, listStations } from '$lib/server/stations';

export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.user) error(401);
  return json(listStations(getDb(), locals.user.id));
};

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const name = String(body.name ?? '').trim().slice(0, 80);
  if (!name) error(400, 'name required');
  const id = createStation(getDb(), locals.user.id, name);
  return json({ id, name }, { status: 201 });
};
```

- [ ] **Step 2:** `src/routes/api/stations/[id]/+server.ts` (update + delete):

```ts
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { getStation, updateStation, deleteStation } from '$lib/server/stations';

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  if (!locals.user) error(401);
  const id = Number(params.id);
  const db = getDb();
  if (!getStation(db, locals.user.id, id)) error(404, 'station not found');
  const body = await request.json().catch(() => ({}));
  updateStation(db, locals.user.id, id, {
    name: typeof body.name === 'string' ? body.name.trim().slice(0, 80) : undefined,
    temperature: typeof body.temperature === 'number' ? body.temperature : undefined
  });
  return json(getStation(db, locals.user.id, id));
};

export const DELETE: RequestHandler = async ({ locals, params }) => {
  if (!locals.user) error(401);
  const id = Number(params.id);
  const db = getDb();
  if (!getStation(db, locals.user.id, id)) error(404, 'station not found');
  deleteStation(db, locals.user.id, id);
  return json({ ok: true });
};
```

- [ ] **Step 3:** `src/routes/api/stations/[id]/next/+server.ts`:

```ts
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { subsonicFor } from '$lib/server/subsonic';
import { nextTrack } from '$lib/server/engine';

export const GET: RequestHandler = async ({ locals, params }) => {
  if (!locals.user) error(401);
  const song = await nextTrack(getDb(), locals.user.id, Number(params.id), subsonicFor(locals.user));
  if (!song) error(404, 'no playable track (station missing or library empty)');
  return json(song);
};
```

- [ ] **Step 4:** `src/routes/api/stations/[id]/feedback/+server.ts`:

```ts
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { recordFeedback, type FeedbackAction } from '$lib/server/stations';

const ACTIONS = new Set<FeedbackAction>(['like', 'dislike', 'skip', 'completed']);

export const POST: RequestHandler = async ({ locals, params, request }) => {
  if (!locals.user) error(401);
  const body = await request.json().catch(() => ({}));
  const action = body.action as FeedbackAction;
  const trackId = String(body.trackId ?? '');
  if (!trackId || !ACTIONS.has(action)) error(400, 'trackId and a valid action are required');
  try {
    recordFeedback(getDb(), locals.user.id, Number(params.id), {
      trackId,
      action,
      mbid: typeof body.mbid === 'string' ? body.mbid : null,
      artist: typeof body.artist === 'string' ? body.artist : null,
      title: typeof body.title === 'string' ? body.title : null,
      album: typeof body.album === 'string' ? body.album : null,
      genre: typeof body.genre === 'string' ? body.genre : null
    });
  } catch {
    error(404, 'station not found');
  }
  return json({ ok: true });
};
```

Note: `'served'` is deliberately NOT accepted from clients — only the engine writes it.

- [ ] **Step 5: Verify gates:**

```bash
npm run dev -- --port 5180 & sleep 6
for m in 'GET /api/stations' 'POST /api/stations' 'PATCH /api/stations/1' 'DELETE /api/stations/1' 'GET /api/stations/1/next' 'POST /api/stations/1/feedback'; do
  set -- $m; curl -s -o /dev/null -w "%{http_code} $1 $2\n" -X $1 "http://localhost:5180$2"; done
kill %1
```
Expected: `401` for all six. `npm run check` → no new errors.

- [ ] **Step 6: Commit** — `feat: stations CRUD, next-track, and feedback API`

---

### Task 8: Player store — station mode

**Files:**
- Modify: `src/lib/player/store.ts`
- Test: `src/lib/player/store.test.ts` (new)

The store is plain TS — testable. Station mode: `startStation(station)` fetches the first track and plays; when `next()` runs past the end of the queue in station mode, the store fetches another track instead of stopping. Like/dislike post feedback; dislike also skips; `completed` is posted on natural track end.

- [ ] **Step 1: Failing test** — `src/lib/player/store.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { player, _resetForTests } from './store';

const song = (id: string) => ({ id, title: id, artist: 'a', album: 'al', duration: 9, coverArt: id, genre: 'Rock' });

beforeEach(() => _resetForTests());
afterEach(() => vi.unstubAllGlobals());

function stubFetchQueue(songs: any[]) {
  let i = 0;
  const calls: { url: string; body?: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
    if (url.includes('/next')) return new Response(JSON.stringify(songs[i++ % songs.length]));
    return new Response(JSON.stringify({ ok: true }));
  }));
  return calls;
}

describe('station mode', () => {
  it('startStation fetches and plays the first track', async () => {
    stubFetchQueue([song('s1')]);
    await player.startStation({ id: 7, name: 'Happy' });
    const st = get(player);
    expect(st.current?.id).toBe('s1');
    expect(st.playing).toBe(true);
    expect(st.station?.id).toBe(7);
  });

  it('next() at queue end fetches another station track', async () => {
    stubFetchQueue([song('s1'), song('s2')]);
    await player.startStation({ id: 7, name: 'Happy' });
    await player.next();
    expect(get(player).current?.id).toBe('s2');
  });

  it('like posts feedback for the current track', async () => {
    const calls = stubFetchQueue([song('s1')]);
    await player.startStation({ id: 7, name: 'Happy' });
    await player.vote('like');
    const fb = calls.find((c) => c.url.includes('/feedback'));
    expect(fb?.body).toMatchObject({ trackId: 's1', action: 'like' });
    expect(get(player).lastVote).toBe('like');
  });

  it('dislike posts feedback and skips', async () => {
    const calls = stubFetchQueue([song('s1'), song('s2')]);
    await player.startStation({ id: 7, name: 'Happy' });
    await player.vote('dislike');
    expect(calls.find((c) => c.body?.action === 'dislike')).toBeTruthy();
    expect(get(player).current?.id).toBe('s2');
  });

  it('trackEnded posts completed then advances', async () => {
    const calls = stubFetchQueue([song('s1'), song('s2')]);
    await player.startStation({ id: 7, name: 'Happy' });
    await player.trackEnded();
    expect(calls.find((c) => c.body?.action === 'completed')?.body.trackId).toBe('s1');
    expect(get(player).current?.id).toBe('s2');
  });

  it('manual skip (next without vote) posts skip feedback', async () => {
    const calls = stubFetchQueue([song('s1'), song('s2')]);
    await player.startStation({ id: 7, name: 'Happy' });
    await player.next();
    expect(calls.find((c) => c.body?.action === 'skip')?.body.trackId).toBe('s1');
  });

  it('playQueue exits station mode', async () => {
    stubFetchQueue([song('s1')]);
    await player.startStation({ id: 7, name: 'Happy' });
    player.playQueue([{ id: 'q1', title: 'q', artist: 'a', album: '', durationSec: 1, coverArtId: 'q1' }], 0);
    expect(get(player).station).toBeNull();
  });

  it('voting resets per track', async () => {
    stubFetchQueue([song('s1'), song('s2')]);
    await player.startStation({ id: 7, name: 'Happy' });
    await player.vote('like');
    await player.next();
    expect(get(player).lastVote).toBeNull();
  });
});
```

- [ ] **Step 2:** `npm test -- store.test` → FAIL.

- [ ] **Step 3: Rewrite** `src/lib/player/store.ts` (full replacement — keeps the Phase 1 public surface; adds station mode):

```ts
import { writable } from 'svelte/store';
import { Queue, type Track } from './queue';

export interface StationRef {
  id: number;
  name: string;
}

export type Vote = 'like' | 'dislike';

export interface PlayerState {
  current: Track | null;
  tracks: Track[];
  index: number;
  playing: boolean;
  station: StationRef | null;
  lastVote: Vote | null;
}

let q = new Queue();
let playing = false;
let station: StationRef | null = null;
let lastVote: Vote | null = null;
/** Snapshot of the current track's subsonic payload fields needed for feedback. */
let currentMeta: { mbid: string | null; artist: string | null; title: string | null; album: string | null; genre: string | null } | null = null;

function snapshot(): PlayerState {
  return { current: q.current, tracks: [...q.tracks], index: q.index, playing, station, lastVote };
}

const { subscribe, set } = writable<PlayerState>(snapshot());
const emit = () => set(snapshot());

/** Map a Subsonic song payload to a player Track. */
export function toTrack(s: any): Track {
  return {
    id: s.id,
    title: s.title ?? 'Unknown',
    artist: s.artist ?? 'Unknown artist',
    album: s.album ?? '',
    durationSec: s.duration ?? 0,
    coverArtId: s.coverArt ?? s.id
  };
}

function metaOf(s: any) {
  return {
    mbid: s.musicBrainzId ?? null,
    artist: s.artist ?? null,
    title: s.title ?? null,
    album: s.album ?? null,
    genre: s.genre ?? null
  };
}

async function postFeedback(action: Vote | 'skip' | 'completed') {
  if (!station || !q.current) return;
  await fetch(`/api/stations/${station.id}/feedback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ trackId: q.current.id, action, ...(currentMeta ?? {}) })
  }).catch(() => {});
}

async function fetchStationTrack(): Promise<boolean> {
  if (!station) return false;
  const res = await fetch(`/api/stations/${station.id}/next`).catch(() => null);
  if (!res?.ok) return false;
  const song = await res.json();
  q.append(toTrack(song));
  if (q.next()) {
    currentMeta = metaOf(song);
    lastVote = null;
    return true;
  }
  return false;
}

async function advance(reason: 'skip' | 'completed') {
  // Don't double-report when an explicit vote already covered this track.
  if (station && lastVote === null) await postFeedback(reason);
  if (q.next()) {
    playing = true;
    lastVote = null;
    currentMeta = null; // unknown for non-station queue items
  } else if (station) {
    const ok = await fetchStationTrack();
    playing = ok;
  } else {
    playing = false;
  }
  emit();
}

export const player = {
  subscribe,

  playQueue(tracks: Track[], startIndex = 0) {
    station = null;
    currentMeta = null;
    lastVote = null;
    q.setQueue(tracks, startIndex);
    playing = true;
    emit();
  },

  async startStation(s: StationRef) {
    station = s;
    lastVote = null;
    q.setQueue([], 0);
    const ok = await fetchStationTrack();
    playing = ok;
    emit();
  },

  async vote(v: Vote) {
    if (!station || !q.current) return;
    lastVote = v;
    await postFeedback(v);
    if (v === 'dislike') {
      await advance('skip'); // advance() won't re-report: lastVote is set
    } else {
      emit();
    }
  },

  /** Natural end of track (audio 'ended'). */
  async trackEnded() {
    await advance('completed');
  },

  /** User-initiated skip (next button / lock screen). */
  async next() {
    await advance('skip');
  },

  prev() {
    if (q.prev()) {
      playing = true;
      lastVote = null;
      currentMeta = null;
    }
    emit();
  },

  addNext(track: Track) { q.addNext(track); emit(); },
  append(track: Track) { q.append(track); emit(); },
  setPlaying(p: boolean) { playing = p; emit(); }
};

/** Test hook: reset module state between cases. */
export function _resetForTests() {
  q = new Queue();
  playing = false;
  station = null;
  lastVote = null;
  currentMeta = null;
  emit();
}
```

Note the behavior change for `advance('completed')` vs Phase 1: when a liked track ends naturally, `lastVote` suppresses the duplicate passive signal. `prev()` keeps Phase 1 semantics.

- [ ] **Step 4:** Update `src/lib/player/Player.svelte` to the new surface — change the `<audio>` handler `onended={() => player.next()}` to `onended={() => player.trackEnded()}`. No other Player change in this task (thumbs UI comes with the restyle, Task 10).

- [ ] **Step 5:** `npm test -- store.test` → 8 passed; `npm test` → all suites pass; `npm run check` → no new errors.
- [ ] **Step 6: Commit** — `feat: station mode in player store with vote/skip/completed feedback`

---

### Task 9: Glass theme foundation

Centralized design tokens + utilities + monochrome SVG icons (spec §3a). No more inline-style soup; no emoji glyphs.

**Files:**
- Create: `src/app.css`, `src/lib/components/Icon.svelte`
- Modify: `src/routes/+layout.svelte` (import app.css), `src/app.html` (background)

- [ ] **Step 1:** `src/app.css`:

```css
:root {
  --bg: #0f1117;
  --bg-gradient: radial-gradient(1200px 800px at 80% -10%, #1d2440 0%, transparent 60%),
                 radial-gradient(1000px 700px at -10% 110%, #14202b 0%, transparent 55%),
                 #0f1117;
  --surface: rgba(255, 255, 255, 0.055);
  --surface-strong: rgba(255, 255, 255, 0.09);
  --border: rgba(255, 255, 255, 0.12);
  --text: #e8eaf0;
  --text-dim: #9aa1b2;
  --accent: #7aa2ff;
  --accent-soft: rgba(122, 162, 255, 0.18);
  --danger: #ff7a7a;
  --radius: 14px;
  --blur: 18px;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  background: var(--bg-gradient);
  background-attachment: fixed;
  color: var(--text);
  font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
  -webkit-font-smoothing: antialiased;
}

a { color: var(--text); text-decoration: none; }
a:hover { color: var(--accent); }

h1, h2 { font-weight: 650; letter-spacing: -0.01em; }

.glass {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  backdrop-filter: blur(var(--blur));
  -webkit-backdrop-filter: blur(var(--blur));
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  padding: 0.5rem 1rem;
  background: var(--surface-strong);
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--text);
  font: inherit;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.btn:hover { background: var(--accent-soft); border-color: var(--accent); }
.btn-icon { padding: 0.5rem; border-radius: 999px; }
.btn-primary { background: var(--accent-soft); border-color: var(--accent); }
.btn-active { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }
.btn-danger:hover { border-color: var(--danger); color: var(--danger); background: rgba(255, 122, 122, 0.12); }

.input {
  width: 100%;
  padding: 0.6rem 0.9rem;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  color: var(--text);
  font: inherit;
}
.input:focus { outline: none; border-color: var(--accent); background: var(--surface-strong); }

.dim { color: var(--text-dim); }
.truncate { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
```

- [ ] **Step 2:** `src/lib/components/Icon.svelte` — single monochrome icon component (24×24 viewBox, `currentColor`):

```svelte
<script lang="ts">
  let { name, size = 20 }: { name: string; size?: number } = $props();

  const paths: Record<string, string> = {
    play: 'M8 5v14l11-7z',
    pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
    prev: 'M6 6h2v12H6zm3.5 6 8.5 6V6z',
    next: 'M16 6h2v12h-2zM6 18l8.5-6L6 6z',
    plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
    'thumb-up': 'M2 10h4v11H2zM22 11c0-1.1-.9-2-2-2h-5.3l.9-4.4v-.3c0-.4-.2-.8-.4-1.1L14 2 8.6 7.6c-.4.3-.6.8-.6 1.4v9c0 1.1.9 2 2 2h7c.8 0 1.5-.5 1.8-1.2l2.1-5c.1-.2.1-.5.1-.7V11z',
    'thumb-down': 'M22 14h-4V3h4zM2 13c0 1.1.9 2 2 2h5.3l-.9 4.4v.3c0 .4.2.8.4 1.1L10 22l5.4-5.6c.4-.3.6-.8.6-1.4V6c0-1.1-.9-2-2-2H7c-.8 0-1.5.5-1.8 1.2l-2.1 5c-.1.2-.1.5-.1.7V13z',
    radio: 'M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8zm0-11a3 3 0 1 0 3 3 3 3 0 0 0-3-3z',
    search: 'M15.5 14h-.8l-.3-.3a6.5 6.5 0 1 0-.7.7l.3.3v.8l5 5 1.5-1.5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z',
    note: 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3z',
    trash: 'M6 7h12l-1 14H7zM9 4h6l1 2H8zM4 6h16v1H4z',
    logout: 'M10 17v-2H3v-2h7v-2l4 3zM19 3h-8v2h8v14h-8v2h8a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z'
  };
</script>

<svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
  <path d={paths[name] ?? ''} />
</svg>
```

- [ ] **Step 3:** `src/routes/+layout.svelte` — import the stylesheet:

```svelte
<script lang="ts">
  import '../app.css';
  let { children } = $props();
</script>

{@render children()}
```

- [ ] **Step 4:** `src/app.html` — remove the inline body styles (now in app.css): change the `<body ...>` tag to `<body data-sveltekit-preload-data="hover">`. Update `theme-color` meta to `#0f1117`.

- [ ] **Step 5:** `npm run check` + `npm run build` → clean.
- [ ] **Step 6: Commit** — `feat: glass dark theme tokens and monochrome icon set`

---

### Task 10: Player + shell restyle (glass, icons, thumbs)

**Files:**
- Modify: `src/lib/player/Player.svelte` (full replacement below), `src/routes/(app)/+layout.svelte` (full replacement below)

- [ ] **Step 1:** Replace `src/lib/player/Player.svelte` markup/styles (script block: keep the Task 8 logic — audio element handlers, Media Session, fmt, elapsed — unchanged; add the Icon import):

```svelte
<script lang="ts">
  import { player } from './store';
  import Icon from '$lib/components/Icon.svelte';

  let audio: HTMLAudioElement | undefined = $state();
  let currentId: string | null = null;

  $effect(() => {
    const st = $player;
    if (!audio) return;

    if (st.current && st.current.id !== currentId) {
      currentId = st.current.id;
      audio.src = `/api/stream/${st.current.id}`;
      if (st.playing) audio.play().catch(() => player.setPlaying(false));
      updateMediaSession(st.current);
    } else if (st.current) {
      if (st.playing && audio.paused) audio.play().catch(() => player.setPlaying(false));
      if (!st.playing && !audio.paused) audio.pause();
    }
  });

  function updateMediaSession(t: { title: string; artist: string; album: string; coverArtId: string }) {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist,
      album: t.album,
      artwork: [
        { src: `/api/coverart/${t.coverArtId}?size=96`, sizes: '96x96' },
        { src: `/api/coverart/${t.coverArtId}?size=512`, sizes: '512x512' }
      ]
    });
    navigator.mediaSession.setActionHandler('play', () => player.setPlaying(true));
    navigator.mediaSession.setActionHandler('pause', () => player.setPlaying(false));
    navigator.mediaSession.setActionHandler('nexttrack', () => player.next());
    navigator.mediaSession.setActionHandler('previoustrack', () => player.prev());
    navigator.mediaSession.setActionHandler('seekto', (d) => {
      if (audio && d.seekTime != null) audio.currentTime = d.seekTime;
    });
  }

  function fmt(s: number) {
    return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  }

  let elapsed = $state(0);
</script>

<audio
  bind:this={audio}
  onended={() => player.trackEnded()}
  onplay={() => player.setPlaying(true)}
  onpause={() => { if (audio && !audio.ended) player.setPlaying(false); }}
  ontimeupdate={() => { if (audio) elapsed = audio.currentTime; }}
></audio>

{#if $player.current}
  <div class="glass player-bar">
    <img src={`/api/coverart/${$player.current.coverArtId}?size=96`} alt="" width="48" height="48" />
    <div class="meta">
      <div class="truncate">{$player.current.title}</div>
      <div class="dim truncate" style="font-size:.8rem">
        {#if $player.station}<span class="station-chip"><Icon name="radio" size={12} /> {$player.station.name}</span> · {/if}
        {$player.current.artist} · {fmt(elapsed)} / {fmt($player.current.durationSec)}
      </div>
    </div>
    {#if $player.station}
      <button class="btn btn-icon {$player.lastVote === 'like' ? 'btn-active' : ''}" onclick={() => player.vote('like')} aria-label="Like (this station)">
        <Icon name="thumb-up" />
      </button>
      <button class="btn btn-icon btn-danger {$player.lastVote === 'dislike' ? 'btn-active' : ''}" onclick={() => player.vote('dislike')} aria-label="Dislike and skip (this station)">
        <Icon name="thumb-down" />
      </button>
    {/if}
    <button class="btn btn-icon" onclick={() => player.prev()} aria-label="Previous"><Icon name="prev" /></button>
    <button class="btn btn-icon btn-primary" onclick={() => player.setPlaying(!$player.playing)} aria-label="Play/pause">
      <Icon name={$player.playing ? 'pause' : 'play'} size={24} />
    </button>
    <button class="btn btn-icon" onclick={() => player.next()} aria-label="Next"><Icon name="next" /></button>
  </div>
{/if}

<style>
  .player-bar {
    position: fixed;
    bottom: 0.75rem;
    left: 0.75rem;
    right: 0.75rem;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.55rem 0.75rem;
    z-index: 10;
  }
  .player-bar img { border-radius: 8px; }
  .meta { flex: 1; min-width: 0; }
  .station-chip { display: inline-flex; align-items: center; gap: 0.25rem; color: var(--accent); }
</style>
```

- [ ] **Step 2:** Replace `src/routes/(app)/+layout.svelte`:

```svelte
<script lang="ts">
  import Player from '$lib/player/Player.svelte';
  import Icon from '$lib/components/Icon.svelte';
  let { data, children } = $props();
</script>

<nav class="glass">
  <a href="/" class="brand"><Icon name="note" /> <span>flipside</span></a>
  <a href="/stations"><Icon name="radio" size={16} /> Stations</a>
  <a href="/artists">Artists</a>
  <a href="/search"><Icon name="search" size={16} /> Search</a>
  <span class="spacer"></span>
  <span class="dim">{data.username}</span>
  <form method="POST" action="/logout">
    <button class="btn btn-icon" aria-label="Sign out" title="Sign out"><Icon name="logout" size={16} /></button>
  </form>
</nav>

<main>
  {@render children()}
</main>

<Player />

<style>
  nav {
    position: sticky;
    top: 0.75rem;
    margin: 0.75rem;
    display: flex;
    gap: 1.1rem;
    align-items: center;
    padding: 0.6rem 1rem;
    z-index: 10;
  }
  nav a { display: inline-flex; align-items: center; gap: 0.35rem; color: var(--text-dim); }
  nav a:hover { color: var(--accent); }
  .brand { color: var(--text); font-weight: 650; }
  .spacer { flex: 1; }
  main { padding: 0.5rem 1.25rem 7rem; }
</style>
```

(The `/stations` link points at Task 11's page.)

- [ ] **Step 3:** `npm test` (store suite still passes), `npm run check`, `npm run build` → clean.
- [ ] **Step 4: Commit** — `feat: glass player bar with station thumbs and icon nav shell`

---

### Task 11: Stations UI + restyle remaining pages

**Files:**
- Create: `src/routes/(app)/stations/+page.server.ts`, `src/routes/(app)/stations/+page.svelte`, `src/routes/(app)/+error.svelte`
- Modify: `src/routes/login/+page.svelte`, `src/routes/(app)/+page.svelte`, `src/routes/(app)/album/[id]/+page.svelte`, `src/routes/(app)/artists/+page.svelte`, `src/routes/(app)/search/+page.svelte`, `src/lib/components/AlbumGrid.svelte`

- [ ] **Step 1:** `src/routes/(app)/stations/+page.server.ts`:

```ts
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { listStations } from '$lib/server/stations';

export const load: PageServerLoad = async ({ locals }) => {
  return { stations: listStations(getDb(), locals.user!.id) };
};
```

- [ ] **Step 2:** `src/routes/(app)/stations/+page.svelte`:

```svelte
<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import { player } from '$lib/player/store';
  import Icon from '$lib/components/Icon.svelte';
  let { data } = $props();

  let newName = $state('');
  let busy = $state(false);

  async function createStation(e: SubmitEvent) {
    e.preventDefault();
    if (!newName.trim() || busy) return;
    busy = true;
    await fetch('/api/stations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: newName.trim() })
    });
    newName = '';
    busy = false;
    await invalidateAll();
  }

  async function removeStation(id: number, name: string) {
    if (!confirm(`Delete station "${name}" and its learned feedback?`)) return;
    await fetch(`/api/stations/${id}`, { method: 'DELETE' });
    await invalidateAll();
  }

  async function setTemperature(id: number, value: string) {
    await fetch(`/api/stations/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ temperature: Number(value) })
    });
  }
</script>

<h1>Stations</h1>
<p class="dim">A station learns from your likes and dislikes — rate songs while it plays and it drifts toward what fits.</p>

<form class="glass create" onsubmit={createStation}>
  <input class="input" bind:value={newName} placeholder="New station name (e.g. Happy)" maxlength="80" />
  <button class="btn btn-primary" disabled={busy}><Icon name="plus" size={16} /> Create</button>
</form>

<div class="list">
  {#each data.stations as s (s.id)}
    <div class="glass row">
      <button class="btn btn-icon btn-primary" onclick={() => player.startStation({ id: s.id, name: s.name })} aria-label={`Play ${s.name}`}>
        <Icon name="play" />
      </button>
      <div class="name truncate">{s.name}</div>
      <label class="dim temp">
        explore
        <input type="range" min="0.1" max="1.5" step="0.05" value={s.temperature}
          onchange={(e) => setTemperature(s.id, (e.target as HTMLInputElement).value)} />
      </label>
      <button class="btn btn-icon btn-danger" onclick={() => removeStation(s.id, s.name)} aria-label={`Delete ${s.name}`}>
        <Icon name="trash" size={16} />
      </button>
    </div>
  {:else}
    <p class="dim">No stations yet — create one above and press play.</p>
  {/each}
</div>

<style>
  .create { display: flex; gap: 0.6rem; padding: 0.75rem; margin-bottom: 1rem; max-width: 34rem; }
  .list { display: flex; flex-direction: column; gap: 0.6rem; max-width: 34rem; }
  .row { display: flex; align-items: center; gap: 0.75rem; padding: 0.6rem 0.75rem; }
  .name { flex: 1; font-weight: 550; }
  .temp { display: inline-flex; align-items: center; gap: 0.4rem; font-size: 0.8rem; }
  .temp input { accent-color: var(--accent); }
</style>
```

- [ ] **Step 3:** `src/routes/(app)/+error.svelte` — the "library engine offline" boundary (spec §8, carried from Phase 1 backlog):

```svelte
<script lang="ts">
  import { page } from '$app/state';
</script>

<div class="glass wrap">
  <h2>Something's offline</h2>
  <p class="dim">
    {page.status === 404
      ? 'That page does not exist.'
      : 'The music library engine is unreachable. Playback and browsing will return once it is back.'}
  </p>
  <a class="btn" href="/">Back to home</a>
</div>

<style>
  .wrap { max-width: 26rem; margin: 18vh auto; padding: 2rem; text-align: center; }
</style>
```

- [ ] **Step 4: Restyle existing pages** — replace inline styles with theme classes; replace the `＋` glyph buttons with `<Icon name="plus" size={16} />` inside `class="btn btn-icon"` buttons and `▶` with `<Icon name="play" size={16} />`; inputs get `class="input"`. Apply to:
  - `src/routes/login/+page.svelte`: wrap the form in `<main class="glass" style="max-width:20rem;margin:20vh auto;padding:1.5rem 1.5rem 1.75rem">`, inputs → `class="input"`, button → `class="btn btn-primary"`, error `<p>` → `style="color:var(--danger)"`. Keep `use:enhance` and field names unchanged.
  - `src/routes/(app)/+page.svelte`: no structural change (headings + AlbumGrid already minimal).
  - `src/lib/components/AlbumGrid.svelte`: keep the grid but move inline styles into a `<style>` block with classes (`grid`, `card`, `cover`, `title`, `artist`) using theme variables (cover `border-radius:10px; background:var(--surface)`).
  - `src/routes/(app)/album/[id]/+page.svelte`: header `<div class="glass" style="display:flex;gap:1rem;align-items:flex-end;padding:1rem;margin-bottom:1rem">`; play-album button `class="btn btn-primary"` with `<Icon name="play" size={16} />`; track-row buttons as described above; row borders `border-bottom:1px solid var(--border)`.
  - `src/routes/(app)/artists/+page.svelte`: list links unchanged, remove inline colors (theme handles them).
  - `src/routes/(app)/search/+page.svelte`: input → `class="input"`; per-song buttons as described; ALSO add the stale-response guard (Phase 1 backlog): a `seq` counter incremented per keystroke, and responses apply only if their captured `seq` still matches:

```ts
  let seq = 0;
  function onInput() {
    clearTimeout(timer);
    const mySeq = ++seq;
    timer = setTimeout(async () => {
      if (q.trim().length < 2) { if (mySeq === seq) results = {}; return; }
      const res = await fetch(`/api/library/search?q=${encodeURIComponent(q)}`);
      if (res.ok && mySeq === seq) results = await res.json();
    }, 250);
  }
```

- [ ] **Step 5: Emoji sweep:** `grep -rn '⏮\|▶\|⏸\|⏭\|＋\|♫\|👍\|👎\|🎵' src/` → must return NOTHING.
- [ ] **Step 6:** `npm test`, `npm run check`, `npm run build` → clean.
- [ ] **Step 7: Commit** — `feat: stations page, error boundary, and glass restyle of all screens`

---

### Task 12: Final verification + status updates

**Files:**
- Modify: `README.md` (status table), `docs/design/notes/phase2-acceptance.md` (create)

- [ ] **Step 1:** Full suite: `npm test` (expect ~50 tests passing across 10 files), `npm run check` (0 errors), `npm run build` (success), `docker build .` if docker available.
- [ ] **Step 2:** README status table: Phase 2 row → `done`; Phase 3 row → `next`.
- [ ] **Step 3:** Create `docs/design/notes/phase2-acceptance.md` — manual checklist (performed on phone/desktop at deploy time):

```markdown
# Phase 2 acceptance checklist (manual, with live Navidrome)

- [ ] Stations page: create a station, see it listed.
- [ ] Press play on a station: a track starts; player bar shows the station chip + thumbs.
- [ ] Thumb-down skips immediately to a new track.
- [ ] Thumb-up lights up; track keeps playing; the same song does not repeat soon after.
- [ ] Like ~5 songs of a similar flavor across a session, skip what doesn't fit;
      verify the station noticeably drifts toward the liked flavor (artist/genre).
- [ ] Same artist never plays twice in a row.
- [ ] Lock screen: next/prev still work during station playback (skip records as skip).
- [ ] Album/search playback still works exactly as in Phase 1 (station mode off).
- [ ] Visual: glass theme on login, nav, player, stations, album, search; no emojis anywhere.
- [ ] Delete a station: it disappears and its learning is gone.
```

- [ ] **Step 4: Commit** — `docs: phase 2 status and acceptance checklist`

---

## Self-review (completed during plan writing)

- **Spec coverage (§4 + §3a):** endless per-station queue (Tasks 6–8), 👍/👎 scoped to station via thumbs only in station mode (8, 10), passive signals with explicit-dominates (3, 8 — `lastVote` suppression), recency weighting (3), confidence (3), artist/genre generalization (3), temperature + floor + no-repeat + artist spacing + per-station ban (4, 6), candidate pool = library sample ∪ rated favorites (6), cold start near-uniform (3+4: neutral 0.5 scores → uniform weights), MusicBrainz ID snapshot for identity (1, 6), glass dark theme + no emojis + centralized styling (9–11), "library engine offline" error state (11, spec §8 carry-over). Deviation noted in header: `station_scores` table deferred (computed on demand) — spec-compatible ("rebuildable cache"), revisit if feedback grows large.
- **Type consistency:** `FeedbackAction`/`FeedbackInput` (Task 2) used by engine (6) and feedback route (7); `SongSource` (6) satisfied by `SubsonicClient` after Task 5 additions; `StationRef`/`Vote`/`PlayerState.station/lastVote` (8) consumed by Player (10) and stations page (11); `Candidate`/`PickOpts` (4) used by engine (6); `Icon` names used in 10/11 all exist in the Task 9 path map.
- **Placeholder scan:** none. All steps carry complete code or precise file-level edit instructions.
- Correction during execution: Task 4's statistical tests originally created a fresh single-draw LCG per iteration (rolls ≈ 0); fixed to share one rng instance, thresholds re-derived.
- Same shared-rng correction applied to Task 6's two statistical engine tests during execution.
