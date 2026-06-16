import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { favorites, toggleFavorite, _resetFavoritesForTests } from './favorites';

beforeEach(() => _resetFavoritesForTests());
afterEach(() => vi.unstubAllGlobals());

describe('favorites store', () => {
  it('toggleFavorite optimistically stars and persists', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true })));
    vi.stubGlobal('fetch', fetchMock);
    await toggleFavorite('s1');
    expect(get(favorites).has('s1')).toBe(true);
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toMatchObject({ method: 'POST' });
  });

  it('toggleFavorite unstars an already-starred track', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }))));
    favorites.set(new Set(['s1']));
    await toggleFavorite('s1');
    expect(get(favorites).has('s1')).toBe(false);
  });

  it('reverts the optimistic change when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    await toggleFavorite('s1');
    expect(get(favorites).has('s1')).toBe(false);
  });
});
