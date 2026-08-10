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
import { GET } from '@/app/api/health/rate-limit/route';

const originalDisabled = process.env.RATE_LIMIT_DISABLED;

beforeEach(() => {
  _resetRateLimitForTests();
  // vitest.config.ts disables the limiter globally; the probe is only
  // meaningful with it on.
  delete process.env.RATE_LIMIT_DISABLED;
});

afterEach(() => {
  _resetRateLimitForTests();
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

  it('surfaces a deliberately disabled limiter as its own state', async () => {
    process.env.RATE_LIMIT_DISABLED = 'true';

    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe('disabled');
  });
});
