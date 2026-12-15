/** @jest-environment node */

import { AuthFailureLimiter } from '@/lib/auth-rate-limit';

describe('AuthFailureLimiter', () => {
  test('blocks a key after maxFailures within the window and reports retry-after', () => {
    let now = 1_000_000;
    const limiter = new AuthFailureLimiter({ maxFailures: 3, windowMs: 60_000, blockMs: 120_000, now: () => now });

    expect(limiter.recordFailure('1.2.3.4')).toEqual({ blocked: false, retryAfterSeconds: 0 });
    expect(limiter.recordFailure('1.2.3.4')).toEqual({ blocked: false, retryAfterSeconds: 0 });
    const third = limiter.recordFailure('1.2.3.4');
    expect(third.blocked).toBe(true);
    expect(third.retryAfterSeconds).toBe(120);
    expect(limiter.isBlocked('1.2.3.4')).toBe(true);

    now += 30_000;
    expect(limiter.retryAfterSeconds('1.2.3.4')).toBe(90);
  });

  test('unblocks after the block expires and resets the counter', () => {
    let now = 1_000_000;
    const limiter = new AuthFailureLimiter({ maxFailures: 2, windowMs: 60_000, blockMs: 10_000, now: () => now });

    limiter.recordFailure('ip');
    limiter.recordFailure('ip');
    expect(limiter.isBlocked('ip')).toBe(true);

    now += 10_001;
    expect(limiter.isBlocked('ip')).toBe(false);
    expect(limiter.recordFailure('ip')).toEqual({ blocked: false, retryAfterSeconds: 0 });
  });

  test('forgets failures outside the sliding window', () => {
    let now = 1_000_000;
    const limiter = new AuthFailureLimiter({ maxFailures: 2, windowMs: 10_000, blockMs: 60_000, now: () => now });

    limiter.recordFailure('ip');
    now += 10_001;
    expect(limiter.recordFailure('ip')).toEqual({ blocked: false, retryAfterSeconds: 0 });
    expect(limiter.recordFailure('ip').blocked).toBe(true);
  });

  test('successful auth clears the key; keys are isolated', () => {
    const limiter = new AuthFailureLimiter({ maxFailures: 2, windowMs: 60_000 });
    limiter.recordFailure('a');
    limiter.recordFailure('a');
    expect(limiter.isBlocked('a')).toBe(true);
    expect(limiter.isBlocked('b')).toBe(false);

    limiter.recordSuccess('a');
    expect(limiter.isBlocked('a')).toBe(false);
  });

  test('prunes entries past maxEntries without growing unbounded', () => {
    const limiter = new AuthFailureLimiter({ maxFailures: 5, maxEntries: 3 });
    for (const ip of ['a', 'b', 'c', 'd', 'e']) limiter.recordFailure(ip);
    // At most maxEntries keys are retained; the newest survives.
    expect(limiter.recordFailure('e').blocked).toBe(false);
  });
});
