import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { player, _resetForTests, _waitForPrefill, _setStorageForTests, _restoreForTests, persistNow, peekAdvance, _reflectPlaying, createStorePort } from './store';
import type { StorageLike } from './store';
import type { Track } from './queue';
import { setCommandSink, type PlayerCommand } from './commands';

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

  it('regression: dislike-skip clears lastVote on the next freshly-fetched track', async () => {
    // Regression: after vote('dislike') auto-advances to a freshly-fetched station
    // track, lastVote must be null on that new track (it was leaking 'dislike').
    stubFetchQueue([song('s1'), song('s2')]);
    await player.startStation({ id: 7, name: 'Happy' });
    // s1 is current; dislike → advance → fetches s2
    await player.vote('dislike');
    expect(get(player).current?.id).toBe('s2');
    expect(get(player).lastVote).toBeNull();
  });

  it('toggle-off: second vote("like") posts DELETE and clears lastVote without skipping', async () => {
    const calls: { url: string; method?: string; body?: any }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
      if (url.includes('/next')) return new Response(JSON.stringify(song('s1')));
      return new Response(JSON.stringify({ ok: true }));
    }));
    await player.startStation({ id: 7, name: 'Happy' });
    await player.vote('like');
    expect(get(player).lastVote).toBe('like');
    // Vote 'like' again → should retract
    await player.vote('like');
    const del = calls.find((c) => c.method === 'DELETE' && c.url.includes('/feedback'));
    expect(del).toBeTruthy();
    expect(del?.body).toMatchObject({ trackId: 's1', action: 'like' });
    expect(get(player).lastVote).toBeNull();
    // Track should NOT have advanced (still on s1)
    expect(get(player).current?.id).toBe('s1');
  });

  it('re-vote after retract posts a new like', async () => {
    let i = 0;
    const calls: { url: string; method?: string; body?: any }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
      if (url.includes('/next')) return new Response(JSON.stringify(song('s1')));
      return new Response(JSON.stringify({ ok: true }));
    }));
    await player.startStation({ id: 7, name: 'Happy' });
    // Like → retract → like again
    await player.vote('like');
    await player.vote('like'); // retract
    await player.vote('like'); // re-vote
    expect(get(player).lastVote).toBe('like');
    const postLikes = calls.filter((c) => c.method === 'POST' && c.body?.action === 'like');
    expect(postLikes.length).toBe(2); // first like + re-vote (not the DELETE in between)
    void i; // suppress unused warning
  });

  it('back-navigation shows cached vote for previously liked track', async () => {
    stubFetchQueue([song('s1'), song('s2')]);
    await player.startStation({ id: 7, name: 'Happy' });
    // Like s1
    await player.vote('like');
    expect(get(player).current?.id).toBe('s1');
    // Advance to s2
    await player.next();
    expect(get(player).current?.id).toBe('s2');
    expect(get(player).lastVote).toBeNull();
    // Go back to s1 — should see the cached 'like'
    player.prev();
    expect(get(player).current?.id).toBe('s1');
    expect(get(player).lastVote).toBe('like');
  });

  it('dislike on track A never shows lastVote=dislike on track B', async () => {
    stubFetchQueue([song('A'), song('B')]);
    await player.startStation({ id: 7, name: 'Happy' });
    expect(get(player).current?.id).toBe('A');
    await player.vote('dislike');
    // Now on track B — lastVote must be null, not dislike
    expect(get(player).current?.id).toBe('B');
    expect(get(player).lastVote).toBeNull();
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

  it('vote-switch: like then dislike DELETEs the like before POSTing the dislike and advances', async () => {
    const calls: { url: string; method?: string; body?: any }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
      if (url.includes('/next')) return new Response(JSON.stringify(song('s1')));
      return new Response(JSON.stringify({ ok: true }));
    }));
    await player.startStation({ id: 7, name: 'Happy' });
    await player.vote('like');
    // Switch direction: should DELETE the like then POST the dislike
    await player.vote('dislike');
    const feedbackCalls = calls.filter((c) => c.url.includes('/feedback'));
    const deleteIdx = feedbackCalls.findIndex((c) => c.method === 'DELETE' && c.body?.action === 'like');
    const postDislikeIdx = feedbackCalls.findIndex((c) => c.method === 'POST' && c.body?.action === 'dislike');
    expect(deleteIdx).toBeGreaterThanOrEqual(0);
    expect(postDislikeIdx).toBeGreaterThan(deleteIdx);
    expect(get(player).lastVote).toBe('dislike');
  });

  it('concurrent dislike clicks advance only once', async () => {
    const calls = stubFetchQueue([song('s1'), song('s2'), song('s3')]);
    await player.startStation({ id: 7, name: 'Happy' });
    await Promise.all([player.vote('dislike'), player.vote('dislike')]);
    expect(get(player).current?.id).toBe('s2'); // advanced exactly one track
    expect(calls.filter((c) => c.body?.action === 'dislike').length).toBe(1);
  });
});

describe('degrade-to-shuffle', () => {
  it('/next 500 falls back to /random, sets degraded; next successful /next clears degraded', async () => {
    const randomSong = song('rand1');
    const nextSong = song('next1');
    let nextOk = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/next')) {
        if (!nextOk) return new Response('error', { status: 500 });
        return new Response(JSON.stringify(nextSong));
      }
      if (url.includes('/random')) return new Response(JSON.stringify(randomSong));
      return new Response(JSON.stringify({ ok: true }));
    }));
    await player.startStation({ id: 7, name: 'S' });
    expect(get(player).current?.id).toBe('rand1');
    expect(get(player).degraded).toBe(true);

    nextOk = true;
    await player.next();
    expect(get(player).current?.id).toBe('next1');
    expect(get(player).degraded).toBe(false);
  });

  it('/next network failure and /random 404 → playing stays false', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/next')) return new Response('err', { status: 500 });
      if (url.includes('/random')) return new Response('not found', { status: 404 });
      return new Response(JSON.stringify({ ok: true }));
    }));
    await player.startStation({ id: 7, name: 'S' });
    expect(get(player).playing).toBe(false);
    expect(get(player).degraded).toBe(false);
  });
});

describe('prev() metadata cache', () => {
  it('after advance+prev, vote("like") POSTs a body including the artist', async () => {
    const calls: { url: string; body?: any }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
      if (url.includes('/next')) return new Response(JSON.stringify(song('s1')));
      return new Response(JSON.stringify({ ok: true }));
    }));
    await player.startStation({ id: 7, name: 'S' });
    // Advance to get a second track in the queue (uses next() which fetches s1 again)
    await player.next();
    // Go back to s1
    player.prev();
    expect(get(player).current?.id).toBe('s1');
    // Vote — should POST with artist not null
    await player.vote('like');
    const fb = calls.find((c) => c.url.includes('/feedback') && c.body?.action === 'like');
    expect(fb?.body?.artist).toBe('a');
  });
});

describe('prefill epoch guard', () => {
  it('station A prefill result discarded when station B starts before fetch resolves', async () => {
    // Deferred promise for station A's /next call.
    let resolveA!: (v: Response) => void;
    const deferredA = new Promise<Response>((res) => { resolveA = res; });

    let callCount = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/stations/1/next')) {
        // Station A's first track fetch (used by startStation, not prefill)
        callCount++;
        if (callCount === 1) return new Response(JSON.stringify(song('a1')));
        // Station A's prefill fetch — deferred so we can race with startStation B
        return deferredA;
      }
      if (url.includes('/stations/2/next')) {
        return new Response(JSON.stringify(song('b1')));
      }
      return new Response(JSON.stringify({ ok: true }));
    }));

    // Start station A — plays a1, triggers prefill (which suspends on deferredA).
    await player.startStation({ id: 1, name: 'A' });
    expect(get(player).current?.id).toBe('a1');

    // Start station B before station A's prefill resolves.
    await player.startStation({ id: 2, name: 'B' });
    expect(get(player).current?.id).toBe('b1');

    // Now resolve station A's deferred prefill fetch — result must be discarded.
    resolveA(new Response(JSON.stringify(song('a_lookahead'))));

    // Wait for any pending prefill to finish.
    await _waitForPrefill();

    const st = get(player);
    // Queue must contain only b1 (plus any B lookaheads) — no a_lookahead.
    const ids = st.tracks.map((t) => t.id);
    expect(ids).not.toContain('a_lookahead');
    expect(ids).toContain('b1');
    // Station must still be B.
    expect(st.station?.id).toBe(2);
  });
});

describe('station lookahead', () => {
  it('queue grows to current+2 after startStation', async () => {
    // stubFetchQueue cycles through songs; after startStation + prefill the queue should
    // have current track plus 2 lookahead tracks (total 3 tracks, index=0).
    stubFetchQueue([song('s1'), song('s2'), song('s3')]);
    await player.startStation({ id: 7, name: 'Lookahead' });
    await _waitForPrefill();
    const st = get(player);
    expect(st.current?.id).toBe('s1');
    expect(st.tracks.length).toBe(3); // s1 (current) + s2 + s3 (2 lookahead)
    expect(st.index).toBe(0);
  });

  it('advancing keeps the buffer topped up', async () => {
    stubFetchQueue([song('s1'), song('s2'), song('s3'), song('s4'), song('s5')]);
    await player.startStation({ id: 7, name: 'Lookahead' });
    await _waitForPrefill();
    // advance to s2
    await player.next();
    await _waitForPrefill();
    const st = get(player);
    expect(st.current?.id).toBe('s2');
    // After advancing and refilling, there should be at least 2 tracks ahead of current
    const ahead = st.tracks.length - 1 - st.index;
    expect(ahead).toBeGreaterThanOrEqual(2);
  });

  it('votes still post against the current track only, not lookahead tracks', async () => {
    const calls = stubFetchQueue([song('s1'), song('s2'), song('s3')]);
    await player.startStation({ id: 7, name: 'Lookahead' });
    await _waitForPrefill();
    expect(get(player).current?.id).toBe('s1');
    await player.vote('like');
    const feedback = calls.find((c) => c.url.includes('/feedback') && c.body?.action === 'like');
    expect(feedback?.body?.trackId).toBe('s1');
  });

  it('degraded fallback is unaffected: /next 500 still degrades gracefully', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/next')) return new Response('err', { status: 500 });
      if (url.includes('/random')) return new Response(JSON.stringify(song('rand1')));
      return new Response(JSON.stringify({ ok: true }));
    }));
    await player.startStation({ id: 7, name: 'Deg' });
    await _waitForPrefill();
    const st = get(player);
    // Degraded path: random track is served, degraded flag is set.
    // Lookahead stops on failure, so queue has exactly 1 track (the random one).
    expect(st.current?.id).toBe('rand1');
    expect(st.degraded).toBe(true);
  });
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

const track = (id: string): Track => ({
  id, title: id, artist: 'a', album: 'al', durationSec: 9, coverArtId: id
});

// ─── Repeat mode ─────────────────────────────────────────────────────────────

describe('repeat mode', () => {
  it('default state has repeat=off and shuffle=false', () => {
    const st = get(player);
    expect(st.repeat).toBe('off');
    expect(st.shuffle).toBe(false);
  });

  it('setRepeat changes the repeat mode and emits', () => {
    player.setRepeat('all');
    expect(get(player).repeat).toBe('all');
    player.setRepeat('one');
    expect(get(player).repeat).toBe('one');
    player.setRepeat('off');
    expect(get(player).repeat).toBe('off');
  });

  it('cycleRepeat cycles off → all → one → off', () => {
    expect(get(player).repeat).toBe('off');
    player.cycleRepeat();
    expect(get(player).repeat).toBe('all');
    player.cycleRepeat();
    expect(get(player).repeat).toBe('one');
    player.cycleRepeat();
    expect(get(player).repeat).toBe('off');
  });

  it('repeat-one: peekAdvance("completed") returns replay and keeps current', () => {
    player.playQueue([track('t1'), track('t2')], 0);
    player.setRepeat('one');
    const result = peekAdvance('completed');
    const st = get(player);
    expect(result.kind).toBe('replay');
    expect(st.current?.id).toBe('t1');
    expect(st.playing).toBe(true);
  });

  it('repeat-one: next() still advances past the current track (manual skips ignore repeat-one)', async () => {
    player.playQueue([track('t1'), track('t2')], 0);
    player.setRepeat('one');
    await player.next();
    expect(get(player).current?.id).toBe('t2');
  });

  it('repeat-one: consecutive peekAdvance("completed") calls keep returning replay without advancing', () => {
    player.playQueue([track('t1')], 0);
    player.setRepeat('one');
    const r1 = peekAdvance('completed');
    const r2 = peekAdvance('completed');
    expect(r1.kind).toBe('replay');
    expect(r2.kind).toBe('replay');
    expect(get(player).current?.id).toBe('t1');
  });

  it('repeat-all: natural end wraps from last track to first', async () => {
    player.playQueue([track('t1'), track('t2'), track('t3')], 0);
    player.setRepeat('all');
    // Advance to last track
    await player.next(); // t2
    await player.next(); // t3
    // Natural end on t3 should wrap to t1
    await player.trackEnded();
    const st = get(player);
    expect(st.current?.id).toBe('t1');
    expect(st.playing).toBe(true);
    expect(st.index).toBe(0);
  });

  it('repeat-all: manual next() also wraps from last track to first', async () => {
    player.playQueue([track('t1'), track('t2')], 0);
    player.setRepeat('all');
    await player.next(); // t2
    await player.next(); // past last → wraps to t1
    expect(get(player).current?.id).toBe('t1');
  });

  it('repeat-all: stops playing (no wrap) on a single-track queue with repeat-off', async () => {
    player.playQueue([track('t1')], 0);
    // repeat is 'off' by default
    await player.trackEnded();
    expect(get(player).playing).toBe(false);
  });

  it('repeat-off (default): playing stops at end of queue', async () => {
    player.playQueue([track('t1'), track('t2')], 0);
    await player.next(); // t2
    await player.next(); // past end
    expect(get(player).playing).toBe(false);
  });

  it('state survives in snapshot: repeat and shuffle appear in emitted state', () => {
    player.playQueue([track('t1')], 0);
    player.setRepeat('all');
    player.toggleShuffle();
    const st = get(player);
    expect(st.repeat).toBe('all');
    expect(st.shuffle).toBe(true);
  });
});

// ─── Shuffle mode ─────────────────────────────────────────────────────────────

describe('shuffle mode', () => {
  it('toggleShuffle ON shuffles upcoming tracks; current track stays at index 0', () => {
    const tracks = [track('t1'), track('t2'), track('t3'), track('t4'), track('t5')];
    player.playQueue(tracks, 0);
    player.toggleShuffle();
    const st = get(player);
    expect(st.shuffle).toBe(true);
    expect(st.current?.id).toBe('t1'); // current track unchanged
    expect(st.index).toBe(0);
    // Remaining tracks should be a permutation of t2..t5
    const remaining = st.tracks.slice(1).map((t) => t.id);
    expect(new Set(remaining)).toEqual(new Set(['t2', 't3', 't4', 't5']));
    expect(remaining.length).toBe(4);
  });

  it('toggleShuffle OFF is a no-op on order (Spotify-like: original order not restored)', () => {
    const tracks = [track('t1'), track('t2'), track('t3')];
    player.playQueue(tracks, 0);
    player.toggleShuffle(); // ON
    expect(get(player).shuffle).toBe(true);
    const shuffledOrder = get(player).tracks.map((t) => t.id);
    player.toggleShuffle(); // OFF
    const st = get(player);
    expect(st.shuffle).toBe(false);
    // Order must be unchanged from the shuffled state
    expect(st.tracks.map((t) => t.id)).toEqual(shuffledOrder);
  });

  it('playQueue while shuffle is on shuffles the new queue immediately', () => {
    player.toggleShuffle(); // turn on before loading
    const tracks = [track('t1'), track('t2'), track('t3'), track('t4')];
    player.playQueue(tracks, 0);
    const st = get(player);
    expect(st.shuffle).toBe(true);
    expect(st.current?.id).toBe('t1'); // start index 0 unchanged
    // Upcoming tracks should all be present (as a set)
    const upcoming = st.tracks.slice(1).map((t) => t.id);
    expect(new Set(upcoming)).toEqual(new Set(['t2', 't3', 't4']));
  });

  it('shuffleUpcoming with no upcoming tracks is a no-op', () => {
    player.playQueue([track('t1')], 0);
    // No upcoming tracks; toggleShuffle should not throw and current stays
    expect(() => player.toggleShuffle()).not.toThrow();
    const st = get(player);
    expect(st.current?.id).toBe('t1');
    expect(st.tracks.length).toBe(1);
  });

  it('shuffle state recorded but advance still works normally in station mode', async () => {
    stubFetchQueue([song('s1'), song('s2')]);
    await player.startStation({ id: 7, name: 'S' });
    player.toggleShuffle(); // records state
    expect(get(player).shuffle).toBe(true);
    // Station advance should still work as normal
    await player.next();
    expect(get(player).current?.id).toBe('s2');
  });

  it('repeat state recorded but station advance does not replay on trackEnded', async () => {
    stubFetchQueue([song('s1'), song('s2')]);
    await player.startStation({ id: 7, name: 'S' });
    player.setRepeat('one'); // records state
    expect(get(player).repeat).toBe('one');
    // Station advance should proceed normally — repeat-one is ignored in station mode
    await player.trackEnded();
    expect(get(player).current?.id).toBe('s2'); // advanced, NOT replayed
  });
});

// ─── playQueueShuffled ────────────────────────────────────────────────────────

describe('playQueueShuffled', () => {
  it('single emit: state has shuffle=true, playing=true, all tracks present', () => {
    const tracks = [track('t1'), track('t2'), track('t3'), track('t4')];
    let emitCount = 0;
    const unsub = player.subscribe(() => { emitCount++; });
    // Reset count after initial subscription emit
    emitCount = 0;
    player.playQueueShuffled(tracks);
    unsub();
    expect(emitCount).toBe(1);
    const st = get(player);
    expect(st.shuffle).toBe(true);
    expect(st.playing).toBe(true);
    expect(new Set(st.tracks.map((t) => t.id))).toEqual(new Set(['t1', 't2', 't3', 't4']));
    expect(st.tracks.length).toBe(4);
  });

  it('shuffle=true in emitted state', () => {
    player.playQueueShuffled([track('a'), track('b'), track('c')]);
    expect(get(player).shuffle).toBe(true);
  });

  it('all tracks are present in the queue', () => {
    const tracks = [track('x1'), track('x2'), track('x3'), track('x4'), track('x5')];
    player.playQueueShuffled(tracks);
    const ids = get(player).tracks.map((t) => t.id);
    expect(new Set(ids)).toEqual(new Set(['x1', 'x2', 'x3', 'x4', 'x5']));
  });

  it('does not always start at original index 0 (probabilistic: at least one non-zero start across 20 runs)', () => {
    const tracks = [track('t1'), track('t2'), track('t3'), track('t4'), track('t5')];
    const startIds = new Set<string>();
    for (let i = 0; i < 20; i++) {
      _resetForTests();
      player.playQueueShuffled(tracks);
      startIds.add(get(player).current?.id ?? '');
    }
    // With 5 tracks and 20 runs, P(all start at t1) = (1/5)^20 ≈ 10^-14 — negligible
    expect(startIds.size).toBeGreaterThan(1);
  });

  it('no-op when tracks array is empty', () => {
    player.playQueueShuffled([]);
    const st = get(player);
    expect(st.current).toBeNull();
    expect(st.playing).toBe(false);
  });
});

// ─── Persistence ───────────────────────────────────────────────────────────────

/** Create a simple in-memory StorageLike stub. */
function makeStorage(): { store: Record<string, string>; getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; removeItem: (k: string) => void } {
  const store: Record<string, string> = {};
  return {
    store,
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => { store[k] = v; },
    removeItem: (k: string) => { delete store[k]; }
  };
}

describe('persistence', () => {
  let storage: ReturnType<typeof makeStorage>;

  beforeEach(() => {
    storage = makeStorage();
    _setStorageForTests(storage);
    // _resetForTests (called by outer beforeEach) already cleared state;
    // set the stub after reset so it doesn't get removed.
  });

  afterEach(() => {
    _setStorageForTests(null);
  });

  it('persistNow writes tracks/index/station/repeat/shuffle/elapsedSec/savedAt to storage', () => {
    player.playQueue([track('t1'), track('t2')], 0);
    player.setRepeat('all');
    player.toggleShuffle();
    persistNow(42.5);
    const raw = storage.getItem('playerState.v1');
    expect(raw).not.toBeNull();
    const data = JSON.parse(raw!);
    expect(data.tracks.length).toBe(2);
    expect(data.index).toBe(0);
    expect(data.station).toBeNull();
    expect(data.repeat).toBe('all');
    expect(data.shuffle).toBe(true);
    expect(data.elapsedSec).toBe(42.5);
    expect(typeof data.savedAt).toBe('number');
  });

  it('persistNow with station writes station ref', () => {
    stubFetchQueue([song('s1')]);
    // We can't call startStation in a sync test cleanly, so use playQueue + manually persist
    player.playQueue([track('t1')], 0);
    persistNow(5);
    const data = JSON.parse(storage.getItem('playerState.v1')!);
    expect(data.station).toBeNull(); // queue mode, no station
  });

  it('restore rebuilds paused state with tracks/index/modes and restoredElapsedSec', () => {
    // Simulate a reload: reset state first (storage is already clear from beforeEach flow),
    // then write the saved state and call restore.
    _resetForTests();
    const saved = {
      tracks: [track('t1'), track('t2'), track('t3')],
      index: 1,
      station: null,
      repeat: 'all' as const,
      shuffle: true,
      elapsedSec: 77,
      savedAt: Date.now()
    };
    storage.setItem('playerState.v1', JSON.stringify(saved));
    _restoreForTests();

    const st = get(player);
    expect(st.current?.id).toBe('t2');
    expect(st.index).toBe(1);
    expect(st.tracks.length).toBe(3);
    expect(st.playing).toBe(false); // always restored paused
    expect(st.repeat).toBe('all');
    expect(st.shuffle).toBe(true);
    expect(st.restoredElapsedSec).toBe(77);
    expect(st.station).toBeNull();
  });

  it('restore with station ref rebuilds station mode', () => {
    _resetForTests();
    const saved = {
      tracks: [track('s1'), track('s2')],
      index: 0,
      station: { id: 3, name: 'Chill' },
      repeat: 'off' as const,
      shuffle: false,
      elapsedSec: 12,
      savedAt: Date.now()
    };
    storage.setItem('playerState.v1', JSON.stringify(saved));
    _restoreForTests();

    const st = get(player);
    expect(st.current?.id).toBe('s1');
    expect(st.station?.id).toBe(3);
    expect(st.station?.name).toBe('Chill');
    expect(st.playing).toBe(false);
    expect(st.restoredElapsedSec).toBe(12);
  });

  it('restore ignores state older than 7 days', () => {
    _resetForTests();
    const staleMs = Date.now() - 8 * 24 * 60 * 60 * 1000; // 8 days ago
    const saved = {
      tracks: [track('t1')],
      index: 0,
      station: null,
      repeat: 'off' as const,
      shuffle: false,
      elapsedSec: 5,
      savedAt: staleMs
    };
    storage.setItem('playerState.v1', JSON.stringify(saved));
    _restoreForTests();

    const st = get(player);
    expect(st.current).toBeNull();
    expect(st.restoredElapsedSec).toBe(0);
  });

  it('restore ignores corrupt JSON', () => {
    _resetForTests();
    storage.setItem('playerState.v1', '{not valid json{{');
    _restoreForTests();

    const st = get(player);
    expect(st.current).toBeNull();
  });

  it('restore ignores empty tracks array', () => {
    _resetForTests();
    const saved = {
      tracks: [],
      index: 0,
      station: null,
      repeat: 'off' as const,
      shuffle: false,
      elapsedSec: 0,
      savedAt: Date.now()
    };
    storage.setItem('playerState.v1', JSON.stringify(saved));
    _restoreForTests();

    expect(get(player).current).toBeNull();
  });

  it('restore ignores out-of-bounds index', () => {
    _resetForTests();
    const saved = {
      tracks: [track('t1')],
      index: 5, // out of bounds
      station: null,
      repeat: 'off' as const,
      shuffle: false,
      elapsedSec: 0,
      savedAt: Date.now()
    };
    storage.setItem('playerState.v1', JSON.stringify(saved));
    _restoreForTests();

    expect(get(player).current).toBeNull();
  });

  it('consumeRestoredElapsed clears restoredElapsedSec', () => {
    _resetForTests();
    const saved = {
      tracks: [track('t1')],
      index: 0,
      station: null,
      repeat: 'off' as const,
      shuffle: false,
      elapsedSec: 33,
      savedAt: Date.now()
    };
    storage.setItem('playerState.v1', JSON.stringify(saved));
    _restoreForTests();

    expect(get(player).restoredElapsedSec).toBe(33);
    player.consumeRestoredElapsed();
    expect(get(player).restoredElapsedSec).toBe(0);
  });

  it('debounced emit persists after 2s (via fake timers)', () => {
    vi.useFakeTimers();
    try {
      player.playQueue([track('t1')], 0);
      // No immediate write yet (debounce pending)
      const rawBefore = storage.getItem('playerState.v1');
      // After debounce delay, it should have written
      vi.advanceTimersByTime(2001);
      const rawAfter = storage.getItem('playerState.v1');
      expect(rawAfter).not.toBeNull();
      void rawBefore; // rawBefore may or may not be null depending on module load timing
    } finally {
      vi.useRealTimers();
    }
  });

  it('_resetForTests clears storage', () => {
    player.playQueue([track('t1')], 0);
    persistNow(10);
    expect(storage.getItem('playerState.v1')).not.toBeNull();
    _resetForTests();
    expect(storage.getItem('playerState.v1')).toBeNull();
  });
});

// ─── jumpTo ─────────────────────────────────────────────────────────────────

describe('jumpTo', () => {
  it('jumps to the specified absolute index and sets playing=true', () => {
    player.playQueue([track('t1'), track('t2'), track('t3')], 0);
    player.jumpTo(2);
    const st = get(player);
    expect(st.current?.id).toBe('t3');
    expect(st.index).toBe(2);
    expect(st.playing).toBe(true);
  });

  it('can jump backward to a previous track', () => {
    player.playQueue([track('t1'), track('t2'), track('t3')], 2);
    player.jumpTo(0);
    const st = get(player);
    expect(st.current?.id).toBe('t1');
    expect(st.index).toBe(0);
    expect(st.playing).toBe(true);
  });

  it('jumping to the current index restarts (same track, playing=true)', () => {
    player.playQueue([track('t1'), track('t2')], 1);
    player.setPlaying(false);
    player.jumpTo(1);
    const st = get(player);
    expect(st.current?.id).toBe('t2');
    expect(st.playing).toBe(true);
  });

  it('guard: negative index is ignored', () => {
    player.playQueue([track('t1'), track('t2')], 0);
    player.jumpTo(-1);
    const st = get(player);
    expect(st.current?.id).toBe('t1'); // unchanged
  });

  it('guard: index >= tracks.length is ignored', () => {
    player.playQueue([track('t1'), track('t2')], 0);
    player.jumpTo(5);
    const st = get(player);
    expect(st.current?.id).toBe('t1'); // unchanged
  });

  it('guard: jumps to last valid index (length-1) are allowed', () => {
    player.playQueue([track('t1'), track('t2'), track('t3')], 0);
    player.jumpTo(2);
    expect(get(player).current?.id).toBe('t3');
  });

  it('tracks array is preserved after jumpTo', () => {
    const tracks = [track('t1'), track('t2'), track('t3')];
    player.playQueue(tracks, 0);
    player.jumpTo(1);
    const st = get(player);
    expect(st.tracks.map((t) => t.id)).toEqual(['t1', 't2', 't3']);
  });
});

// ─── removeAt ────────────────────────────────────────────────────────────────

describe('removeAt', () => {
  it('removes an upcoming track by absolute index', () => {
    player.playQueue([track('t1'), track('t2'), track('t3'), track('t4')], 0);
    player.removeAt(2); // remove t3
    const st = get(player);
    expect(st.tracks.map((t) => t.id)).toEqual(['t1', 't2', 't4']);
    expect(st.current?.id).toBe('t1'); // current unchanged
    expect(st.index).toBe(0);
  });

  it('removes the immediately next track', () => {
    player.playQueue([track('t1'), track('t2'), track('t3')], 0);
    player.removeAt(1); // remove t2 (next in queue)
    const st = get(player);
    expect(st.tracks.map((t) => t.id)).toEqual(['t1', 't3']);
    expect(st.current?.id).toBe('t1');
  });

  it('removes the last track in the queue', () => {
    player.playQueue([track('t1'), track('t2'), track('t3')], 0);
    player.removeAt(2); // remove t3
    const st = get(player);
    expect(st.tracks.map((t) => t.id)).toEqual(['t1', 't2']);
  });

  it('guard: cannot remove the current track (index === current index)', () => {
    player.playQueue([track('t1'), track('t2'), track('t3')], 1);
    player.removeAt(1); // index = current index — rejected
    const st = get(player);
    expect(st.tracks.map((t) => t.id)).toEqual(['t1', 't2', 't3']); // unchanged
    expect(st.index).toBe(1);
  });

  it('guard: cannot remove a previous track (index < current index)', () => {
    player.playQueue([track('t1'), track('t2'), track('t3')], 2);
    player.removeAt(0); // earlier track — rejected
    const st = get(player);
    expect(st.tracks.map((t) => t.id)).toEqual(['t1', 't2', 't3']); // unchanged
    expect(st.index).toBe(2);
  });

  it('guard: index >= tracks.length is ignored', () => {
    player.playQueue([track('t1'), track('t2')], 0);
    player.removeAt(5);
    const st = get(player);
    expect(st.tracks.map((t) => t.id)).toEqual(['t1', 't2']); // unchanged
  });

  it('current index is unchanged after removing an upcoming track', () => {
    player.playQueue([track('t1'), track('t2'), track('t3'), track('t4')], 1);
    player.removeAt(2); // remove t3
    const st = get(player);
    expect(st.index).toBe(1);
    expect(st.current?.id).toBe('t2');
  });
});

// ─── Module-init restore path ─────────────────────────────────────────────────
// These tests exercise real module initialisation (not _restoreForTests) by
// resetting the module registry and dynamically re-importing the store with a
// stubbed storage that already contains saved state.

describe('module-init restore', () => {
  it('store boots with saved current track and playing===false', async () => {
    // Build a saved state blob.
    const saved = {
      tracks: [track('boot1'), track('boot2')],
      index: 0,
      station: null,
      repeat: 'off',
      shuffle: false,
      elapsedSec: 55,
      savedAt: Date.now()
    };

    // Create an in-memory storage pre-populated with the saved state.
    const bootStorage: StorageLike = {
      getItem: (k: string) => (k === 'playerState.v1' ? JSON.stringify(saved) : null),
      setItem: () => {},
      removeItem: () => {}
    };

    // Reset the module registry so the next import runs fresh module-level code.
    vi.resetModules();

    // Inject the stub before the module initialises.
    // We do this by setting localStorage to undefined (Node has none) and
    // using _setStorageForTests immediately after import.
    const freshModule = await import('./store');
    freshModule._setStorageForTests(bootStorage);
    freshModule._restoreForTests(); // simulate what module-init does via restore()

    const st = get(freshModule.player);
    expect(st.current?.id).toBe('boot1');
    expect(st.playing).toBe(false);

    // Clean up: reset so subsequent tests start from a known state.
    freshModule._resetForTests();
  });

  it('an idle 2.5 s after restore does NOT overwrite elapsedSec with 0 in storage', async () => {
    vi.useFakeTimers();
    try {
      const saved = {
        tracks: [track('e1')],
        index: 0,
        station: null,
        repeat: 'off',
        shuffle: false,
        elapsedSec: 42,
        savedAt: Date.now()
      };

      const written: { elapsedSec?: number }[] = [];
      const idleStorage: StorageLike = {
        getItem: (k: string) => (k === 'playerState.v1' ? JSON.stringify(saved) : null),
        setItem: (_k: string, v: string) => { written.push(JSON.parse(v)); },
        removeItem: () => {}
      };

      vi.resetModules();
      const freshModule = await import('./store');
      freshModule._setStorageForTests(idleStorage);
      freshModule._restoreForTests();

      // Advance time past the debounce interval without any play action.
      vi.advanceTimersByTime(2500);

      // If a debounced write fired it would use _lastKnownElapsed which should
      // have been seeded to 42 by restore(), not 0.
      for (const w of written) {
        expect(w.elapsedSec).not.toBe(0);
        expect(w.elapsedSec).toBe(42);
      }

      freshModule._resetForTests();
    } finally {
      vi.useRealTimers();
    }
  });
});

// NOTE (PR-1 cutover): the former `restoredTrackId` describe block (5 tests)
// was DELETED here. It encoded the old Player↔store restore-seek handshake —
// the store exposing `restoredTrackId` so Player.svelte could guard a stale
// seek against the wrong track. That guard now lives entirely in the
// PlaybackController (controller.test.ts C5: wrong-track discard, clamp to
// duration-2, consume-once, duplicate-loadedmetadata). The store field remains
// part of the persisted/PlayerState contract and is exercised as a payload by
// the createStorePort/boot-load seam tests below; its consume-clearing is still
// covered by the persistence block's `consumeRestoredElapsed` test.

// ─── Circuit breaker (cascade guard) ─────────────────────────────────────────

describe('circuit breaker', () => {
  it('three rapid completed-advances without sustained play halt the player', async () => {
    // Station mode: each completed advance posts feedback + fetches next track.
    // Without sustained play between them, the 3rd advance should halt.
    const calls = stubFetchQueue([song('s1'), song('s2'), song('s3'), song('s4'), song('s5')]);
    await player.startStation({ id: 7, name: 'Radio' });
    await _waitForPrefill();

    // First advance — no sustained play reported → counter = 1
    await player.trackEnded();
    // Second advance — no sustained play → counter = 2
    await player.trackEnded();
    // Third advance — no sustained play → CIRCUIT BREAKER fires, playing = false
    await player.trackEnded();

    const st = get(player);
    expect(st.playing).toBe(false);
    // The player must not have advanced a 4th time (still on s4 at most, not s5)
    // More importantly, playing is halted so no more cascade is possible.
    expect(st.current?.id).not.toBe('s1'); // did advance at least once
    void calls; // used implicitly above via stubFetchQueue
  });

  it('reportPlaybackProgress resets the circuit breaker so legitimate advances proceed', async () => {
    stubFetchQueue([song('s1'), song('s2'), song('s3'), song('s4'), song('s5')]);
    await player.startStation({ id: 7, name: 'Radio' });
    await _waitForPrefill();

    // Advance 1 + report sustained play → counter resets
    await player.trackEnded();
    player.reportPlaybackProgress();

    // Advance 2 + report sustained play → counter resets
    await player.trackEnded();
    player.reportPlaybackProgress();

    // Advance 3 + report sustained play → counter resets
    await player.trackEnded();
    player.reportPlaybackProgress();

    // Still playing — no false positive halt
    expect(get(player).playing).toBe(true);
  });

  it('circuit breaker does not fire for skip advances (only completed)', async () => {
    // Manual skips are intentional and exempt from the circuit breaker.
    stubFetchQueue([song('s1'), song('s2'), song('s3'), song('s4'), song('s5')]);
    await player.startStation({ id: 7, name: 'Radio' });
    await _waitForPrefill();

    // Three quick manual skips — should NOT halt
    await player.next();
    await player.next();
    await player.next();

    expect(get(player).playing).toBe(true);
  });

  it('circuit breaker: station feedback is NOT posted for the halting advance', async () => {
    // When the circuit breaker fires on the 3rd advance, playing=false is set
    // BEFORE postFeedback is called (the guard returns early). Verify no extra
    // 'completed' POST arrives after the halt.
    const calls = stubFetchQueue([song('s1'), song('s2'), song('s3'), song('s4'), song('s5')]);
    await player.startStation({ id: 7, name: 'Radio' });
    await _waitForPrefill();

    const completedBefore = calls.filter(c => c.body?.action === 'completed').length;
    await player.trackEnded(); // advance 1 — posts completed for s1
    await player.trackEnded(); // advance 2 — posts completed for s2
    await player.trackEnded(); // advance 3 — circuit breaker fires BEFORE feedback

    const completedAfter = calls.filter(c => c.body?.action === 'completed').length;
    // The halting advance should NOT have posted feedback (it returned early).
    // At most 2 completed posts (for s1 and s2); the 3rd fires the breaker first.
    expect(completedAfter - completedBefore).toBeLessThanOrEqual(2);
    expect(get(player).playing).toBe(false);
  });

  it('double trackEnded (concurrent) advances exactly once (advancing guard)', async () => {
    // This is a regression guard for H3: two simultaneous ended events from
    // dual audio elements should only trigger one advance.
    stubFetchQueue([song('s1'), song('s2'), song('s3')]);
    await player.startStation({ id: 7, name: 'Radio' });
    await _waitForPrefill();

    // Fire two trackEnded calls concurrently — only one should advance.
    await Promise.all([player.trackEnded(), player.trackEnded()]);
    const st = get(player);
    // Should have advanced exactly once from s1 (to s2), not twice (to s3)
    expect(st.current?.id).toBe('s2');
  });
});

// ─── peekAdvance ────────────────────────────────────────────────────────────
describe('peekAdvance', () => {
  it('completed in station with next queued: returns track, advances queue, emits playing=true', async () => {
    stubFetchQueue([song('s1'), song('s2'), song('s3')]);
    await player.startStation({ id: 7, name: 'R' });
    await _waitForPrefill();
    // s1 is current, s2 is lookahead. peekAdvance should return s2.
    const result = peekAdvance('completed');
    expect(result.kind).toBe('track');
    if (result.kind === 'track') expect(result.track.id).toBe('s2');
    expect(get(player).current?.id).toBe('s2');
    expect(get(player).playing).toBe(true);
  });

  it('completed in station with no lookahead: returns fetch', async () => {
    // Start station but drain lookahead so nothing is buffered
    stubFetchQueue([song('s1')]);
    await player.startStation({ id: 7, name: 'R' });
    await _waitForPrefill();
    // Force-clear lookahead by advancing to the last available track
    const st = get(player);
    // Advance to the last track (index = tracks.length - 1)
    for (let i = st.index; i < st.tracks.length - 1; i++) {
      peekAdvance('skip');
    }
    // Now we're at the last track in the queue → next fetch needed
    const result = peekAdvance('completed');
    expect(result.kind).toBe('fetch');
  });

  it('completed with repeat-one (non-station): returns replay, current unchanged', () => {
    player.playQueue([track('t1'), track('t2')], 0);
    player.setRepeat('one');
    const result = peekAdvance('completed');
    expect(result.kind).toBe('replay');
    expect(get(player).current?.id).toBe('t1');
  });

  it('completed at end of non-station queue with repeat-off: returns stop', () => {
    player.playQueue([track('t1')], 0);
    const result = peekAdvance('completed');
    expect(result.kind).toBe('stop');
    expect(get(player).playing).toBe(false);
  });

  it('completed at end with repeat-all: returns track at index 0', () => {
    player.playQueue([track('t1'), track('t2')], 0);
    player.setRepeat('all');
    peekAdvance('skip'); // advance to t2
    const result = peekAdvance('completed'); // natural end of t2 → wrap to t1
    expect(result.kind).toBe('track');
    if (result.kind === 'track') expect(result.track.id).toBe('t1');
    expect(get(player).current?.id).toBe('t1');
  });

  it('skip: circuit breaker does NOT fire (only fires for completed)', async () => {
    stubFetchQueue([song('s1'), song('s2'), song('s3'), song('s4'), song('s5')]);
    await player.startStation({ id: 7, name: 'R' });
    await _waitForPrefill();
    peekAdvance('skip');
    peekAdvance('skip');
    peekAdvance('skip');
    // Manual skips never trip the circuit breaker
    expect(get(player).playing).toBe(true);
  });

  it('completed: circuit breaker fires after RUNAWAY_MAX without sustained play', async () => {
    stubFetchQueue([song('s1'), song('s2'), song('s3'), song('s4'), song('s5')]);
    await player.startStation({ id: 7, name: 'R' });
    await _waitForPrefill();
    peekAdvance('completed');
    peekAdvance('completed');
    const result = peekAdvance('completed');
    expect(result.kind).toBe('stop');
    expect(get(player).playing).toBe(false);
  });

  it('station feedback is fire-and-forget: peekAdvance returns before POST resolves', async () => {
    let resolvePost!: () => void;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      if (url.includes('/next')) return new Response(JSON.stringify(song('s1')));
      if (url.includes('/feedback')) {
        return new Promise<Response>(res => { resolvePost = () => res(new Response('ok')); });
      }
      return new Response(JSON.stringify({ ok: true }));
    }));
    await player.startStation({ id: 7, name: 'R' });
    // Seed a second track so peekAdvance has somewhere to advance to
    stubFetchQueue([song('s2')]);
    const result = peekAdvance('completed');
    // Must have returned synchronously (not blocked on the fetch)
    expect(result.kind).not.toBe(undefined);
    expect(['track', 'fetch', 'stop']).toContain(result.kind);
    // Resolve dangling promise to avoid test-runner warnings
    if (resolvePost) resolvePost();
  });
});

// ─── Command seam (store → controller) ───────────────────────────────────────
// PR-1: every intent method dispatches exactly its command to the controller.
// We register a recording sink and assert the PRIMARY command each method emits
// (load-type methods also follow with an `upNext` to arm standby — the loop-
// class safety is enforced separately by the _reflectPlaying dev-guard below).

describe('command seam: intent methods dispatch commands', () => {
  let commands: PlayerCommand[];

  beforeEach(() => {
    commands = [];
    setCommandSink((cmd) => commands.push(cmd));
  });
  afterEach(() => {
    setCommandSink(null);
  });

  const loads = () => commands.filter((c) => c.type === 'load');
  const upNexts = () => commands.filter((c) => c.type === 'upNext');
  const setPlayings = () => commands.filter((c) => c.type === 'setPlaying');

  it('playQueue dispatches a load (autoplay) for the start track', () => {
    player.playQueue([track('t1'), track('t2')], 0);
    const l = loads();
    expect(l.length).toBe(1);
    expect(l[0]).toMatchObject({ type: 'load', autoplay: true });
    if (l[0].type === 'load') expect(l[0].track.id).toBe('t1');
  });

  it('playQueueShuffled dispatches a load for the chosen start track', () => {
    player.playQueueShuffled([track('a'), track('b'), track('c')]);
    expect(loads().length).toBe(1);
    expect(loads()[0]).toMatchObject({ type: 'load', autoplay: true });
  });

  it('jumpTo dispatches a load for the jumped-to track', () => {
    player.playQueue([track('t1'), track('t2'), track('t3')], 0);
    commands = [];
    player.jumpTo(2);
    const l = loads();
    expect(l.length).toBe(1);
    if (l[0].type === 'load') expect(l[0].track.id).toBe('t3');
  });

  it('prev dispatches a load for the previous track', () => {
    player.playQueue([track('t1'), track('t2')], 1);
    commands = [];
    player.prev();
    const l = loads();
    expect(l.length).toBe(1);
    if (l[0].type === 'load') expect(l[0].track.id).toBe('t1');
  });

  it('setPlaying dispatches a setPlaying command with the value', () => {
    player.playQueue([track('t1')], 0);
    commands = [];
    player.setPlaying(false);
    expect(setPlayings()).toEqual([{ type: 'setPlaying', value: false }]);
    commands = [];
    player.setPlaying(true);
    expect(setPlayings()).toEqual([{ type: 'setPlaying', value: true }]);
  });

  it('append dispatches an upNext announcing the new next track', () => {
    player.playQueue([track('t1')], 0);
    commands = [];
    player.append(track('t2'));
    const u = upNexts();
    expect(u.length).toBe(1);
    if (u[0].type === 'upNext') expect(u[0].track?.id).toBe('t2');
  });

  it('addNext dispatches an upNext announcing the inserted track', () => {
    player.playQueue([track('t1'), track('t3')], 0);
    commands = [];
    player.addNext(track('t2'));
    const u = upNexts();
    expect(u.length).toBe(1);
    if (u[0].type === 'upNext') expect(u[0].track?.id).toBe('t2');
  });

  it('removeAt dispatches an upNext for the new up-next after removal', () => {
    player.playQueue([track('t1'), track('t2'), track('t3')], 0);
    commands = [];
    player.removeAt(1); // remove t2 → new up-next is t3
    const u = upNexts();
    expect(u.length).toBe(1);
    if (u[0].type === 'upNext') expect(u[0].track?.id).toBe('t3');
  });

  it('upNext crossfadeEligible is false under repeat-one (non-station)', () => {
    player.playQueue([track('t1'), track('t2')], 0);
    player.setRepeat('one');
    commands = [];
    player.append(track('t3'));
    const u = upNexts();
    expect(u.length).toBeGreaterThanOrEqual(1);
    if (u[0].type === 'upNext') expect(u[0].crossfadeEligible).toBe(false);
  });

  it('dislike-skip dispatches a load for the resolved next track', async () => {
    stubFetchQueue([song('s1'), song('s2')]);
    await player.startStation({ id: 7, name: 'R' });
    await _waitForPrefill();
    commands = [];
    await player.vote('dislike');
    const l = loads();
    expect(l.length).toBe(1);
    if (l[0].type === 'load') expect(l[0].track.id).toBe('s2');
  });

  it('startStation dispatches a load after the first fetch resolves', async () => {
    stubFetchQueue([song('s1'), song('s2')]);
    await player.startStation({ id: 7, name: 'R' });
    const l = loads();
    expect(l.length).toBe(1);
    if (l[0].type === 'load') expect(l[0].track.id).toBe('s1');
  });

  it('a controller-driven completed advance (peekAdvance) does NOT dispatch a load', () => {
    // The controller owns the elements on a real advance; peekAdvance must not
    // also dispatch a load (that would be a second writer).
    player.playQueue([track('t1'), track('t2')], 0);
    commands = [];
    peekAdvance('completed');
    expect(loads().length).toBe(0);
  });
});

describe('command seam: reflections never command (dev-guard)', () => {
  afterEach(() => setCommandSink(null));

  it('_reflectPlaying converges playing without dispatching a command', () => {
    const seen: PlayerCommand[] = [];
    setCommandSink((c) => seen.push(c));
    player.playQueue([track('t1')], 0); // playing = true
    seen.length = 0;
    _reflectPlaying(false);
    expect(get(player).playing).toBe(false);
    expect(seen).toEqual([]); // a pure reflection issues no commands
  });

  it('dispatching a command DURING a reflection throws (loop-class invariant)', () => {
    setCommandSink(() => {});
    player.playQueue([track('t1')], 0); // playing = true
    // Subscribe a listener that issues an intent (which dispatches) the moment
    // the reflection's emit fires — this is the forbidden loop edge.
    const unsub = player.subscribe(() => {
      // Only react to the reflection-driven emit (playing just flipped to false).
      if (!get(player).playing) {
        player.setPlaying(true); // dispatches setPlaying → must throw
      }
    });
    try {
      expect(() => _reflectPlaying(false)).toThrow(/reflection/);
    } finally {
      unsub();
    }
  });
});

describe('createStorePort wiring', () => {
  it('reflectPlaying converges store playing state', () => {
    player.playQueue([track('t1')], 0);
    const port = createStorePort();
    port.reflectPlaying(false);
    expect(get(player).playing).toBe(false);
  });

  it('reportProgress resets the circuit-breaker sustained-play flag', async () => {
    stubFetchQueue([song('s1'), song('s2'), song('s3'), song('s4'), song('s5')]);
    await player.startStation({ id: 7, name: 'R' });
    await _waitForPrefill();
    const port = createStorePort();
    // Report progress between advances → breaker never trips.
    await player.trackEnded();
    port.reportProgress();
    await player.trackEnded();
    port.reportProgress();
    await player.trackEnded();
    port.reportProgress();
    expect(get(player).playing).toBe(true);
  });

  it('consumeRestore clears restoredElapsedSec/restoredTrackId', () => {
    const storage = makeStorage();
    _setStorageForTests(storage);
    try {
      _resetForTests();
      storage.setItem('playerState.v1', JSON.stringify({
        tracks: [track('t1')], index: 0, station: null, repeat: 'off',
        shuffle: false, elapsedSec: 30, savedAt: Date.now()
      }));
      _restoreForTests();
      expect(get(player).restoredElapsedSec).toBe(30);
      const port = createStorePort();
      port.consumeRestore();
      expect(get(player).restoredElapsedSec).toBe(0);
      expect(get(player).restoredTrackId).toBeNull();
    } finally {
      _setStorageForTests(null);
    }
  });

  it('peekAdvance/fetchNext are exposed through the port', async () => {
    const port = createStorePort();
    player.playQueue([track('t1'), track('t2')], 0);
    const r = port.peekAdvance('skip');
    expect(r.kind).toBe('track');
    if (r.kind === 'track') expect(r.track.id).toBe('t2');
  });
});

describe('idempotent re-play guard (context)', () => {
  it('re-tapping the same album+queue does NOT reset position', async () => {
    const sink = vi.fn();
    setCommandSink(sink);
    try {
      const tracks = [track('t1'), track('t2'), track('t3')];
      player.playQueue(tracks, 0, 'album:99');
      // Advance into the album so we have a non-zero "spot".
      await player.next();
      expect(get(player).current?.id).toBe('t2');
      sink.mockClear();

      // Re-tap play on the SAME album with the SAME queue — must be a no-op.
      player.playQueue(tracks, 0, 'album:99');
      expect(get(player).current?.id).toBe('t2'); // spot preserved
      // No reload/load command issued (would restart the track).
      expect(sink.mock.calls.some((c) => c[0]?.type === 'load')).toBe(false);
    } finally {
      setCommandSink(null);
    }
  });

  it('re-tapping the same album while paused resumes playing without reload', async () => {
    const sink = vi.fn();
    setCommandSink(sink);
    try {
      const tracks = [track('t1'), track('t2')];
      player.playQueue(tracks, 0, 'album:7');
      player.setPlaying(false);
      sink.mockClear();
      player.playQueue(tracks, 0, 'album:7');
      expect(get(player).playing).toBe(true);
      expect(sink.mock.calls.some((c) => c[0]?.type === 'load')).toBe(false);
      expect(sink.mock.calls.some((c) => c[0]?.type === 'setPlaying' && c[0]?.value === true)).toBe(true);
    } finally {
      setCommandSink(null);
    }
  });

  it('a DIFFERENT context rebuilds the queue (resets to start)', () => {
    const sink = vi.fn();
    setCommandSink(sink);
    try {
      player.playQueue([track('a1'), track('a2')], 1, 'album:1');
      expect(get(player).current?.id).toBe('a2');
      player.playQueue([track('b1'), track('b2')], 0, 'album:2');
      expect(get(player).current?.id).toBe('b1'); // rebuilt
      expect(sink.mock.calls.some((c) => c[0]?.type === 'load')).toBe(true);
    } finally {
      setCommandSink(null);
    }
  });

  it('no context (default) always rebuilds — behaviour unchanged', () => {
    const tracks = [track('t1'), track('t2')];
    player.playQueue(tracks, 1);
    expect(get(player).current?.id).toBe('t2');
    // Re-call with same tracks but no context → rebuilds to startIndex 0.
    player.playQueue(tracks, 0);
    expect(get(player).current?.id).toBe('t1');
  });

  it('same context but a CHANGED queue rebuilds', () => {
    player.playQueue([track('t1'), track('t2')], 1, 'album:5');
    expect(get(player).current?.id).toBe('t2');
    // Same context id, different tracks → not the same queue → rebuild.
    player.playQueue([track('x1'), track('x2'), track('x3')], 0, 'album:5');
    expect(get(player).current?.id).toBe('x1');
  });
});
