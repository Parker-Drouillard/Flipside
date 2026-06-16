import { describe, it, expect } from 'vitest';
import { isSwipeMatch, type SwipeActionKey } from './swipe';

describe('isSwipeMatch', () => {
  it('matches a decisive horizontal swipe in the configured direction', () => {
    expect(isSwipeMatch(100, 5, 'right')).toBe(true);
    expect(isSwipeMatch(-100, 5, 'left')).toBe(true);
  });

  it('rejects a swipe in the wrong direction', () => {
    expect(isSwipeMatch(-100, 5, 'right')).toBe(false);
    expect(isSwipeMatch(100, 5, 'left')).toBe(false);
  });

  it('rejects movement below the distance threshold', () => {
    expect(isSwipeMatch(30, 2, 'right')).toBe(false);
    expect(isSwipeMatch(-30, 2, 'left')).toBe(false);
  });

  it('rejects a too-vertical drag (scrolling, not swiping)', () => {
    expect(isSwipeMatch(100, 100, 'right')).toBe(false);
    expect(isSwipeMatch(-100, 100, 'left')).toBe(false);
  });
});

describe('SwipeActionKey', () => {
  it('is satisfied by the four allowed values', () => {
    const keys: SwipeActionKey[] = ['none', 'add_library', 'favorite', 'queue'];
    expect(keys).toHaveLength(4);
  });
});
