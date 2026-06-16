import { writable, type Writable } from 'svelte/store';

/**
 * localStorage-backed view preferences for browse pages (shared pool, etc).
 * Mirrors the favorites.ts pattern but persists scalar enums rather than a set.
 * All localStorage access is browser-guarded so SSR is a no-op.
 */

export type GroupBy = 'albums' | 'songs' | 'collections';
export type Density = 'large' | 'compact' | 'text' | 'jukebox';

const GROUP_BY_KEY = 'viewPrefs.groupBy';
const DENSITY_KEY = 'viewPrefs.density';

const GROUP_BY_VALUES: GroupBy[] = ['albums', 'songs', 'collections'];
const DENSITY_VALUES: Density[] = ['large', 'compact', 'text', 'jukebox'];

function isBrowser(): boolean {
  return typeof localStorage !== 'undefined';
}

function read<T extends string>(key: string, allowed: T[], fallback: T): T {
  if (!isBrowser()) return fallback;
  try {
    const v = localStorage.getItem(key);
    return v && (allowed as string[]).includes(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

function persisted<T extends string>(key: string, allowed: T[], fallback: T): Writable<T> {
  const store = writable<T>(read(key, allowed, fallback));
  store.subscribe((v) => {
    if (!isBrowser()) return;
    try {
      localStorage.setItem(key, v);
    } catch {
      /* storage full / disabled — preference simply won't persist */
    }
  });
  return store;
}

/** How the pool is grouped: by albums, by songs, or by uploader collection. */
export const groupBy = persisted<GroupBy>(GROUP_BY_KEY, GROUP_BY_VALUES, 'albums');

/** Row density / size for browse rendering. */
export const density = persisted<Density>(DENSITY_KEY, DENSITY_VALUES, 'large');
