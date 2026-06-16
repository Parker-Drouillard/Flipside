export type SwipeDirection = 'left' | 'right';

/** A swipe action a direction can be bound to. 'none' means the direction does nothing. */
export type SwipeActionKey = 'none' | 'add_library' | 'favorite' | 'queue';

const THRESHOLD = 70; // px of horizontal travel to count as a swipe

/**
 * Pure swipe decision: a decisive horizontal drag past the threshold, in the
 * given direction, that isn't really a vertical scroll.
 */
export function isSwipeMatch(dx: number, dy: number, direction: SwipeDirection, threshold = THRESHOLD): boolean {
  if (Math.abs(dx) < threshold) return false;
  if (Math.abs(dx) <= Math.abs(dy) * 1.5) return false; // too vertical → treat as scroll
  return direction === 'right' ? dx > 0 : dx < 0;
}

export interface SwipeOpts {
  enabled: boolean;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
}

/**
 * Svelte action: fire `onSwipeLeft`/`onSwipeRight` on a horizontal pointer swipe.
 * Both directions are live at once. Gives a little translate feedback toward the
 * finger while dragging, then snaps back. A direction with no handler is inert.
 */
export function swipe(node: HTMLElement, opts: SwipeOpts) {
  let startX = 0;
  let startY = 0;
  let tracking = false;

  function down(e: PointerEvent) {
    if (!opts.enabled || e.pointerType === 'mouse') return; // touch/pen only
    startX = e.clientX;
    startY = e.clientY;
    tracking = true;
  }

  function move(e: PointerEvent) {
    if (!tracking) return;
    const dx = e.clientX - startX;
    // Only translate toward a direction that has a handler; dampened.
    const allowLeft = !!opts.onSwipeLeft;
    const allowRight = !!opts.onSwipeRight;
    let shift = dx;
    if (dx > 0 && !allowRight) shift = 0;
    if (dx < 0 && !allowLeft) shift = 0;
    node.style.transform = `translateX(${shift * 0.5}px)`;
  }

  function end(e: PointerEvent) {
    if (!tracking) return;
    tracking = false;
    node.style.transform = '';
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (opts.onSwipeRight && isSwipeMatch(dx, dy, 'right')) opts.onSwipeRight();
    else if (opts.onSwipeLeft && isSwipeMatch(dx, dy, 'left')) opts.onSwipeLeft();
  }

  node.addEventListener('pointerdown', down);
  node.addEventListener('pointermove', move);
  node.addEventListener('pointerup', end);
  node.addEventListener('pointercancel', end);

  return {
    update(next: SwipeOpts) { opts = next; },
    destroy() {
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', end);
      node.removeEventListener('pointercancel', end);
    }
  };
}

/**
 * Map an action key to a zero-arg handler bound to one track/row, or `undefined`
 * for 'none' (so a direction with no action stays inert). Shared by every call
 * site so swipe behaviour stays consistent wherever the gesture is wired up.
 */
export interface SwipeActionHandlers {
  add_library: () => void;
  favorite: () => void;
  queue: () => void;
}

export function swipeHandler(key: SwipeActionKey, handlers: SwipeActionHandlers): (() => void) | undefined {
  switch (key) {
    case 'add_library': return handlers.add_library;
    case 'favorite': return handlers.favorite;
    case 'queue': return handlers.queue;
    default: return undefined; // 'none'
  }
}
