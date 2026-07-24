/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  _resetRateLimitForTests,
  checkRateLimit,
  rateLimitResponse,
} from '@/lib/rate-limit';

const originalDisabled = process.env.RATE_LIMIT_DISABLED;
const originalEnabled = process.env.RATE_LIMIT_ENABLED;

beforeEach(() => {
  _resetRateLimitForTests();
  delete process.env.RATE_LIMIT_DISABLED;
  delete process.env.RATE_LIMIT_ENABLED;
});

afterEach(() => {
  _resetRateLimitForTests();
  if (originalDisabled === undefined) delete process.env.RATE_LIMIT_DISABLED;
  else process.env.RATE_LIMIT_DISABLED = originalDisabled;
  if (originalEnabled === undefined) delete process.env.RATE_LIMIT_ENABLED;
  else process.env.RATE_LIMIT_ENABLED = originalEnabled;
});

describe('checkRateLimit', () => {
  it('allows requests under the limit', () => {
    const now = 1_000_000;
    for (let i = 0; i < 5; i++) {
      const result = checkRateLimit({
        bucket: 'test:under',
        key: '10.0.0.1',
        limit: 5,
        windowMs: 60_000,
        now,
      });
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(5 - (i + 1));
      expect(result.limit).toBe(5);
    }
  });

  it('blocks over limit with remaining=0', () => {
    const now = 2_000_000;
    const opts = {
      bucket: 'test:over',
      key: '10.0.0.2',
      limit: 3,
      windowMs: 60_000,
      now,
    } as const;

    expect(checkRateLimit(opts).allowed).toBe(true);
    expect(checkRateLimit(opts).allowed).toBe(true);
    expect(checkRateLimit(opts).allowed).toBe(true);

    const blocked = checkRateLimit(opts);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.limit).toBe(3);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    expect(blocked.resetAt).toBe(now + 60_000);
  });

  it('does not share counters across buckets', () => {
    const now = 3_000_000;
    const key = '10.0.0.3';
    for (let i = 0; i < 2; i++) {
      checkRateLimit({ bucket: 'bucket-a', key, limit: 2, windowMs: 60_000, now });
    }
    const blockedA = checkRateLimit({
      bucket: 'bucket-a',
      key,
      limit: 2,
      windowMs: 60_000,
      now,
    });
    expect(blockedA.allowed).toBe(false);

    const otherBucket = checkRateLimit({
      bucket: 'bucket-b',
      key,
      limit: 2,
      windowMs: 60_000,
      now,
    });
    expect(otherBucket.allowed).toBe(true);
  });

  it('does not share counters across IPs', () => {
    const now = 4_000_000;
    const bucket = 'test:ips';
    for (let i = 0; i < 2; i++) {
      checkRateLimit({
        bucket,
        key: '203.0.113.1',
        limit: 2,
        windowMs: 60_000,
        now,
      });
    }
    expect(
      checkRateLimit({
        bucket,
        key: '203.0.113.1',
        limit: 2,
        windowMs: 60_000,
        now,
      }).allowed
    ).toBe(false);

    expect(
      checkRateLimit({
        bucket,
        key: '203.0.113.2',
        limit: 2,
        windowMs: 60_000,
        now,
      }).allowed
    ).toBe(true);
  });

  it('always allows when RATE_LIMIT_DISABLED=true', () => {
    process.env.RATE_LIMIT_DISABLED = 'true';
    const now = 5_000_000;
    for (let i = 0; i < 50; i++) {
      const result = checkRateLimit({
        bucket: 'test:disabled',
        key: '10.0.0.4',
        limit: 1,
        windowMs: 60_000,
        now,
      });
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(1);
    }
  });

  it('_resetRateLimitForTests clears state', () => {
    const now = 6_000_000;
    const opts = {
      bucket: 'test:reset',
      key: '10.0.0.5',
      limit: 1,
      windowMs: 60_000,
      now,
    } as const;
    expect(checkRateLimit(opts).allowed).toBe(true);
    expect(checkRateLimit(opts).allowed).toBe(false);

    _resetRateLimitForTests();
    expect(checkRateLimit(opts).allowed).toBe(true);
  });
});

describe('rateLimitResponse', () => {
  it('returns 429 with Retry-After and rate-limit headers', async () => {
    const result = {
      allowed: false,
      remaining: 0,
      limit: 10,
      resetAt: 1_700_000_060_000,
      retryAfterSec: 42,
    };
    const res = rateLimitResponse(result);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('42');
    expect(res.headers.get('X-RateLimit-Limit')).toBe('10');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Reset')).toBe('1700000060');
    const body = await res.json();
    expect(body.error).toMatch(/too many requests/i);
  });
});
