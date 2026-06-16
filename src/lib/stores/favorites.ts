import { writable, get } from 'svelte/store';

/**
 * App-wide "liked songs" state, backed by native Navidrome stars (per-user).
 * The heart toggles optimistically and reverts if the server rejects.
 */
export const favorites = writable<Set<string>>(new Set());

let loaded = false;

/** Seed the store from the server once (call on app mount). */
export async function loadFavorites(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const res = await fetch('/api/favorites');
    if (res.ok) {
      const { ids } = await res.json();
      if (Array.isArray(ids)) favorites.set(new Set(ids));
    }
  } catch {
    loaded = false; // allow a retry on the next mount
  }
}

/** Toggle a song's starred state — optimistic, reverting on failure. */
export async function toggleFavorite(id: string): Promise<void> {
  const has = get(favorites).has(id);
  setMembership(id, !has);
  try {
    const res = await fetch('/api/favorites', {
      method: has ? 'DELETE' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id })
    });
    if (!res.ok) throw new Error('favorite toggle failed');
  } catch {
    setMembership(id, has); // revert
  }
}

function setMembership(id: string, member: boolean): void {
  favorites.update((s) => {
    const next = new Set(s);
    if (member) next.add(id);
    else next.delete(id);
    return next;
  });
}

/** Test hook: reset module state between cases. */
export function _resetFavoritesForTests(): void {
  loaded = false;
  favorites.set(new Set());
}
