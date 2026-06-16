import { writable, get } from 'svelte/store';

export interface ToastItem {
  id: number;
  message: string;
  type: 'info' | 'error';
}

let _nextId = 0;
const MAX_TOASTS = 3;

/** The active toast queue. */
export const toasts = writable<ToastItem[]>([]);

/** Injectable dismiss scheduler — override in tests. */
let _schedule: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms);

/** For testing: replace the scheduler and reset state. */
export function _resetToastForTests(scheduler?: (fn: () => void, ms: number) => unknown) {
  _nextId = 0;
  toasts.set([]);
  _schedule = scheduler ?? ((fn, ms) => setTimeout(fn, ms));
}

/**
 * Enqueue a toast. Trims to MAX_TOASTS most recent; auto-dismisses after 3s.
 */
export function toast(message: string, type: 'info' | 'error' = 'info'): number {
  const id = ++_nextId;
  toasts.update((list) => {
    const trimmed = list.length >= MAX_TOASTS ? list.slice(-(MAX_TOASTS - 1)) : list;
    return [...trimmed, { id, message, type }];
  });
  _schedule(() => dismiss(id), 3000);
  return id;
}

/** Manually dismiss a toast by id. */
export function dismiss(id: number) {
  toasts.update((list) => list.filter((t) => t.id !== id));
}

/** Convenience: show an error toast. */
export function toastError(message: string): number {
  return toast(message, 'error');
}
