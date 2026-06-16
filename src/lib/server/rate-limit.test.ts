import { describe, it, expect } from 'vitest';
import { RateLimiter } from './rate-limit';

describe('RateLimiter', () => {
  it('allows up to max attempts then blocks', () => {
    const rl = new RateLimiter(3, 60_000);
    expect(rl.allowed('k')).toBe(true);
    rl.recordFailure('k');
    rl.recordFailure('k');
    rl.recordFailure('k');
    expect(rl.allowed('k')).toBe(false);
    expect(rl.allowed('other')).toBe(true);
  });

  it('forgets attempts outside the window', () => {
    let now = 0;
    const rl = new RateLimiter(1, 1000, () => now);
    rl.recordFailure('k');
    expect(rl.allowed('k')).toBe(false);
    now = 1500;
    expect(rl.allowed('k')).toBe(true);
  });

  it('clears on success', () => {
    const rl = new RateLimiter(1, 60_000);
    rl.recordFailure('k');
    rl.recordSuccess('k');
    expect(rl.allowed('k')).toBe(true);
  });
});
