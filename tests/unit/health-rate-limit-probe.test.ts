/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  _resetRateLimitForTests,
  _setRateLimitBackendForTests,
  _setRateLimitStoreForTests,
} from '@/lib/rate-limit';
import {
  GET,
  _resetRateLimitProbeCacheForTests,
} from '@/app/api/health/rate-limit/route';

const originalDisabled = process.env.RATE_LIMIT_DISABLED;

beforeEach(() => {
  _resetRateLimitForTests();
  _resetRateLimitProbeCacheForTests();
  // vitest.config.ts disables the limiter globally; the probe is only
  // meaningful with it on.
  delete process.env.RATE_LIMIT_DISABLED;
});

afterEach(() => {
  _resetRateLimitForTests();
  _resetRateLimitProbeCacheForTests();
  if (originalDisabled === undefined) delete process.env.RATE_LIMIT_DISABLED;
  else process.env.RATE_LIMIT_DISABLED = originalDisabled;
});

describe('GET /api/health/rate-limit (#1257)', () => {
  it('reports healthy when the limiter store answers', async () => {
    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.status).toBe('healthy');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('reports 503 degraded when the limiter store throws', async () => {
    _setRateLimitBackendForTests('db');
    _setRateLimitStoreForTests({
      hit: async () => {
        throw new Error('invalid byte sequence for encoding "UTF8": 0x00');
      },
    });

    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.ok).toBe(false);
    expect(body.status).toBe('degraded');
    expect(body.error).toBe('rate_limit_backend_error');
    expect(body.backend).toBe('db');
  });

  it('never leaks the underlying error detail', async () => {
    _setRateLimitBackendForTests('db');
    _setRateLimitStoreForTests({
      hit: async () => {
        throw new Error('postgres://user:hunter2@host/db is unreachable');
      },
    });

    const body = await (await GET()).json();
    expect(JSON.stringify(body)).not.toContain('hunter2');
  });

  it('surfaces a deliberately disabled limiter as not-ok without paging', async () => {
    process.env.RATE_LIMIT_DISABLED = 'true';

    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe('disabled');
    expect(body.ok).toBe(false);
  });

  // The probe writes on every check, so an unauthenticated flood must not
  // become a write amplifier against one hot row (#1257 review).
  it('does not hit the store once per request', async () => {
    let hitCount = 0;
    _setRateLimitBackendForTests('db');
    _setRateLimitStoreForTests({
      hit: async (_id, windowMs, now) => {
        hitCount += 1;
        return { count: 1, resetAt: now + windowMs };
      },
    });

    for (let i = 0; i < 25; i++) {
      const res = await GET();
      expect(res.status).toBe(200);
    }

    expect(hitCount).toBe(1);
  });

  it('collapses concurrent probes into a single in-flight check', async () => {
    let hitCount = 0;
    _setRateLimitBackendForTests('db');
    _setRateLimitStoreForTests({
      hit: async (_id, windowMs, now) => {
        hitCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { count: 1, resetAt: now + windowMs };
      },
    });

    const results = await Promise.all(Array.from({ length: 10 }, () => GET()));

    expect(results.every((res) => res.status === 200)).toBe(true);
    expect(hitCount).toBe(1);
  });
});
