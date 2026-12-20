export interface CooldownResult {
  allowed: boolean;
  retryAfterMs: number;
}

/**
 * Lightweight per-key cooldown limiter for real-time location updates.
 * Keyed by `${userId}:${tripId}` on a single instance.
 *
 * Multi-instance note:
 * For strict global rate limiting when one user could bounce between replicas,
 * back this check with Redis (`SET key 1 PX minIntervalMs NX`) without changing
 * the Socket.IO handler contract.
 */
export class LocationRateLimiter {
  private readonly lastAllowedAt = new Map<string, number>();

  constructor(private readonly minIntervalMs: number) {}

  check(key: string, now = Date.now()): CooldownResult {
    if (this.minIntervalMs <= 0) {
      this.lastAllowedAt.set(key, now);
      return { allowed: true, retryAfterMs: 0 };
    }

    const previous = this.lastAllowedAt.get(key);
    if (previous !== undefined) {
      const elapsed = now - previous;
      if (elapsed < this.minIntervalMs) {
        return {
          allowed: false,
          retryAfterMs: this.minIntervalMs - elapsed,
        };
      }
    }

    this.lastAllowedAt.set(key, now);
    return { allowed: true, retryAfterMs: 0 };
  }

  clearKey(key: string): void {
    this.lastAllowedAt.delete(key);
  }

  /**
   * Removes stale entries older than `maxAgeMs` so memory stays bounded
   * across long-lived processes with many transient trips.
   */
  prune(maxAgeMs: number, now = Date.now()): void {
    for (const [key, ts] of this.lastAllowedAt.entries()) {
      if (now - ts > maxAgeMs) {
        this.lastAllowedAt.delete(key);
      }
    }
  }
}
