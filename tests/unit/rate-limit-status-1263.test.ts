/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1263: a rate-limit denial must say whose fault it is.
 *
 * 429 is a statement about the caller ("you sent too many"). When the durable
 * limiter throws and a fail-closed route denies on its behalf, the caller did
 * nothing wrong — that is a server fault and must be 5xx. #1257 stayed
 * invisible because a total limiter outage was reported as ordinary throttling:
 * agents dutifully backed off and retried, and no 5xx alarm ever fired.
 */
import { describe, it, expect } from 'vitest';
import {
  rateLimitStatus,
  rateLimitResponse,
  type RateLimitResult,
} from '@/lib/rate-limit';

const base: RateLimitResult = {
  allowed: false,
  remaining: 0,
  limit: 60,
  resetAt: Date.now() + 60_000,
  retryAfterSec: 60,
  backend: 'db',
};

describe('#1263 rate-limit denial status', () => {
  it('genuine exhaustion is 429 — the caller really did send too much', () => {
    expect(rateLimitStatus({ ...base, backendError: undefined })).toBe(429);
    expect(rateLimitStatus({ ...base, backendError: false })).toBe(429);
  });

  it('limiter backend failure is 503, not 429', () => {
    expect(rateLimitStatus({ ...base, backendError: true })).toBe(503);
  });

  it('an allowed result is still classified 429 if ever rendered', () => {
    // rateLimitResponse is only called on denial; guard the contract anyway.
    expect(rateLimitStatus({ ...base, allowed: true })).toBe(429);
  });

  it('rateLimitResponse returns 503 with Retry-After when the limiter failed', async () => {
    const res = rateLimitResponse({ ...base, backendError: true });
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('60');
    const body = await res.json();
    expect(body.error).toMatch(/unavailable/i);
    // Must not blame the caller for our outage.
    expect(body.error).not.toMatch(/too many/i);
  });

  it('rateLimitResponse returns 429 for ordinary throttling', async () => {
    const res = rateLimitResponse({ ...base });
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error).toMatch(/too many/i);
  });

  it('an explicit message still wins, on either path', async () => {
    const throttled = rateLimitResponse({ ...base }, 'Slow down');
    expect(throttled.status).toBe(429);
    expect((await throttled.json()).error).toBe('Slow down');

    const down = rateLimitResponse({ ...base, backendError: true }, 'Slow down');
    expect(down.status).toBe(503);
    expect((await down.json()).error).toBe('Slow down');
  });

  it('rate-limit headers survive on both paths', () => {
    for (const backendError of [true, false]) {
      const res = rateLimitResponse({ ...base, backendError });
      expect(res.headers.get('X-RateLimit-Limit')).toBe('60');
      expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
      expect(res.headers.get('X-RateLimit-Reset')).toBeTruthy();
    }
  });

  it('never leaks limiter internals to the caller', async () => {
    const res = rateLimitResponse({ ...base, backendError: true });
    const body = await res.json();
    expect(JSON.stringify(body)).not.toMatch(/postgres|prisma|RateLimitBucket|0x00/i);
  });
});
