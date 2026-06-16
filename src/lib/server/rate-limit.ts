export class RateLimiter {
  private attempts = new Map<string, number[]>();

  constructor(
    private max = 5,
    private windowMs = 15 * 60_000,
    private clock: () => number = Date.now
  ) {}

  private prune(key: string): number[] {
    const cutoff = this.clock() - this.windowMs;
    const list = (this.attempts.get(key) ?? []).filter((t) => t > cutoff);
    this.attempts.set(key, list);
    return list;
  }

  allowed(key: string): boolean {
    return this.prune(key).length < this.max;
  }

  recordFailure(key: string): void {
    this.prune(key).push(this.clock());
  }

  recordSuccess(key: string): void {
    this.attempts.delete(key);
  }
}

/** Shared instance for login attempts (keyed by ip|username — 5 per 15 min). */
export const loginLimiter = new RateLimiter();

/** Per-IP ceiling to prevent credential-stuffing across many usernames (50 per 15 min). */
export const loginIpLimiter = new RateLimiter(50, 15 * 60_000);
