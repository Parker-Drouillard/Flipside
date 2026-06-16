import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { toasts, toast, dismiss, toastError, _resetToastForTests } from './toast';

describe('toast store', () => {
  beforeEach(() => _resetToastForTests(() => {})); // no-op scheduler: don't auto-dismiss

  it('enqueues a toast with the given message', () => {
    toast('Hello world');
    const list = get(toasts);
    expect(list).toHaveLength(1);
    expect(list[0].message).toBe('Hello world');
    expect(list[0].type).toBe('info');
  });

  it('enqueues an error toast with type=error', () => {
    toastError('Something broke');
    const list = get(toasts);
    expect(list[0].type).toBe('error');
  });

  it('dismiss removes the toast by id', () => {
    const id = toast('Bye');
    dismiss(id);
    expect(get(toasts)).toHaveLength(0);
  });

  it('dismissing a non-existent id is a no-op', () => {
    toast('Stay');
    dismiss(9999);
    expect(get(toasts)).toHaveLength(1);
  });

  it('caps the queue at max 3 toasts', () => {
    toast('one');
    toast('two');
    toast('three');
    toast('four'); // should evict 'one'
    const list = get(toasts);
    expect(list).toHaveLength(3);
    expect(list.map((t) => t.message)).toEqual(['two', 'three', 'four']);
  });

  it('auto-expires via injectable clock', () => {
    const callbacks: Array<{ fn: () => void; ms: number }> = [];
    _resetToastForTests((fn, ms) => callbacks.push({ fn, ms }));

    const id = toast('Temp');
    expect(get(toasts)).toHaveLength(1);
    // Simulate 3000ms passing
    expect(callbacks).toHaveLength(1);
    expect(callbacks[0].ms).toBe(3000);
    callbacks[0].fn(); // fire the dismiss
    expect(get(toasts)).toHaveLength(0);
    void id; // suppress unused warning
  });

  it('multiple toasts each get their own auto-expire callback', () => {
    const callbacks: Array<{ fn: () => void; ms: number }> = [];
    _resetToastForTests((fn, ms) => callbacks.push({ fn, ms }));

    toast('A');
    toast('B');
    toast('C');
    expect(callbacks).toHaveLength(3);
    // Fire only the second dismiss
    callbacks[1].fn();
    const msgs = get(toasts).map((t) => t.message);
    expect(msgs).toEqual(['A', 'C']);
  });
});
