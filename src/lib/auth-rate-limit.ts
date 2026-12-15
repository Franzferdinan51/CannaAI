/**
 * Simple in-memory failed-authentication throttle.
 *
 * Tracks failures per client key (usually the request IP) inside a sliding
 * window; once `maxFailures` is reached the key is blocked for `blockMs`.
 * In-memory is the right scope here: CannaAI is a single-process server and
 * a restart clearing the throttle is harmless (failures must be re-earned).
 */

export interface AuthFailureLimiterOptions {
  maxFailures?: number;
  windowMs?: number;
  blockMs?: number;
  maxEntries?: number;
  now?: () => number;
}

interface Entry {
  failures: number;
  windowStart: number;
  blockedUntil: number;
}

export class AuthFailureLimiter {
  private readonly entries = new Map<string, Entry>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly blockMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: AuthFailureLimiterOptions = {}) {
    this.maxFailures = options.maxFailures ?? 10;
    this.windowMs = options.windowMs ?? 5 * 60_000;
    this.blockMs = options.blockMs ?? 5 * 60_000;
    this.maxEntries = options.maxEntries ?? 1000;
    this.now = options.now ?? Date.now;
  }

  private freshEntry(now: number): Entry {
    return { failures: 0, windowStart: now, blockedUntil: 0 };
  }

  /** Seconds until the key may try again; 0 when not blocked. */
  retryAfterSeconds(key: string): number {
    const entry = this.entries.get(key);
    if (!entry) return 0;
    const now = this.now();
    if (entry.blockedUntil > now) {
      return Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000));
    }
    if (entry.blockedUntil !== 0) {
      // Block expired — start a clean slate.
      this.entries.delete(key);
    }
    return 0;
  }

  isBlocked(key: string): boolean {
    return this.retryAfterSeconds(key) > 0;
  }

  recordFailure(key: string): { blocked: boolean; retryAfterSeconds: number } {
    const now = this.now();
    this.prune(now);
    let entry = this.entries.get(key);
    if (!entry || (entry.blockedUntil === 0 && now - entry.windowStart > this.windowMs)) {
      entry = this.freshEntry(now);
    }
    if (entry.blockedUntil > now) {
      return { blocked: true, retryAfterSeconds: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000)) };
    }
    entry.failures += 1;
    if (entry.failures >= this.maxFailures) {
      entry.blockedUntil = now + this.blockMs;
    }
    this.entries.set(key, entry);
    const retry = entry.blockedUntil > now ? Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000)) : 0;
    return { blocked: retry > 0, retryAfterSeconds: retry };
  }

  recordSuccess(key: string): void {
    this.entries.delete(key);
  }

  reset(): void {
    this.entries.clear();
  }

  private prune(now: number): void {
    if (this.entries.size < this.maxEntries) return;
    for (const [key, entry] of this.entries) {
      const expiredBlock = entry.blockedUntil !== 0 && entry.blockedUntil <= now;
      const expiredWindow = entry.blockedUntil === 0 && now - entry.windowStart > this.windowMs;
      if (expiredBlock || expiredWindow) this.entries.delete(key);
    }
    // Hard cap: drop the oldest entries rather than grow without bound.
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

/** Shared limiter used by the API auth gate. */
export const apiAuthLimiter = new AuthFailureLimiter();
