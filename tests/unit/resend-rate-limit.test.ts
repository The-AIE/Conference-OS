/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as logger from '@/lib/logger';
import * as rateLimit from '@/lib/rate-limit';
import {
  _resetResendRateLimitForTests,
  _setResendRateLimitBackendForTests,
  _setResendRateLimitClockForTests,
  _setResendRateLimitStoreForTests,
  RESEND_SEND_BUCKET_ID,
  RESEND_SEND_LIMIT,
  RESEND_SEND_WINDOW_MS,
  resolveResendRateLimitBackend,
  waitForResendSendSlot,
} from '@/lib/resend-rate-limit';

const originalBackend = process.env.RESEND_RATE_LIMIT_BACKEND;
const originalVercelEnv = process.env.VERCEL_ENV;
const originalAppEnv = process.env.NEXT_PUBLIC_APP_ENV;

beforeEach(() => {
  _resetResendRateLimitForTests();
  delete process.env.RESEND_RATE_LIMIT_BACKEND;
  delete process.env.VERCEL_ENV;
  delete process.env.NEXT_PUBLIC_APP_ENV;
});

afterEach(() => {
  _resetResendRateLimitForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (originalBackend === undefined) delete process.env.RESEND_RATE_LIMIT_BACKEND;
  else process.env.RESEND_RATE_LIMIT_BACKEND = originalBackend;
  if (originalVercelEnv === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = originalVercelEnv;
  if (originalAppEnv === undefined) delete process.env.NEXT_PUBLIC_APP_ENV;
  else process.env.NEXT_PUBLIC_APP_ENV = originalAppEnv;
});

describe('resolveResendRateLimitBackend', () => {
  it('defaults to memory outside production', async () => {
    expect(await resolveResendRateLimitBackend({})).toBe('memory');
  });

  it('uses db in production', async () => {
    expect(
      await resolveResendRateLimitBackend({ VERCEL_ENV: 'production' })
    ).toBe('db');
    expect(
      await resolveResendRateLimitBackend({ NEXT_PUBLIC_APP_ENV: 'production' })
    ).toBe('db');
  });

  it('honors RESEND_RATE_LIMIT_BACKEND=db outside production', async () => {
    expect(
      await resolveResendRateLimitBackend({ RESEND_RATE_LIMIT_BACKEND: 'db' })
    ).toBe('db');
  });

  it('honors an explicit memory override even in production', async () => {
    expect(
      await resolveResendRateLimitBackend({
        VERCEL_ENV: 'production',
        RESEND_RATE_LIMIT_BACKEND: 'memory',
      })
    ).toBe('memory');
  });
});

describe('waitForResendSendSlot (in-memory)', () => {
  it('resolves immediately for sequential calls within the limit', async () => {
    _setResendRateLimitBackendForTests('memory');
    const started = Date.now();
    for (let i = 0; i < RESEND_SEND_LIMIT; i++) {
      await waitForResendSendSlot();
    }
    expect(Date.now() - started).toBeLessThan(50);
  });

  it('paces calls past the window boundary once the limit is exceeded', async () => {
    _setResendRateLimitBackendForTests('memory');
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    for (let i = 0; i < RESEND_SEND_LIMIT; i++) {
      await waitForResendSendSlot();
    }

    const started = Date.now();
    let resolved = false;
    const pending = waitForResendSendSlot().then(() => {
      resolved = true;
    });

    await Promise.resolve();
    expect(resolved).toBe(false);

    await vi.advanceTimersByTimeAsync(RESEND_SEND_WINDOW_MS + 49);
    await Promise.resolve();
    expect(resolved).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(resolved).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(
      RESEND_SEND_WINDOW_MS + 50
    );
  });

  it('resets the counter after the window so a later call is immediate again', async () => {
    _setResendRateLimitBackendForTests('memory');
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);

    for (let i = 0; i < RESEND_SEND_LIMIT; i++) {
      await waitForResendSendSlot();
    }

    const overLimit = waitForResendSendSlot();
    await vi.advanceTimersByTimeAsync(RESEND_SEND_WINDOW_MS + 50);
    await overLimit;

    const afterResetStarted = Date.now();
    await waitForResendSendSlot();
    expect(Date.now()).toBe(afterResetStarted);
  });

  it('fails open on a backend/DB error and does not throw', async () => {
    const errorSpy = vi.spyOn(logger, 'logError').mockImplementation(() => {});
    _setResendRateLimitStoreForTests({
      hit: async () => {
        throw new Error('simulated db outage');
      },
    });

    await expect(waitForResendSendSlot()).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalledWith(
      'resend rate limiter backend error — failing open',
      expect.any(Error),
      expect.objectContaining({ scope: 'resend-rate-limit' })
    );
  });

  it('fails open after the bounded retry window instead of hanging', async () => {
    const warnSpy = vi.spyOn(logger, 'logWarn').mockImplementation(() => {});
    _setResendRateLimitStoreForTests({
      hit: async (_id, windowMs, now) => ({
        count: RESEND_SEND_LIMIT + 1,
        resetAt: now + windowMs,
      }),
    });

    vi.useFakeTimers();
    vi.setSystemTime(3_000_000);

    const pending = waitForResendSendSlot();
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(pending).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(
      'resend rate limiter exhausted retries — failing open',
      expect.objectContaining({
        scope: 'resend-rate-limit',
        attempts: 15,
        limit: RESEND_SEND_LIMIT,
      })
    );
  });

  it('invokes the durable increment with the global bucket id and 1s window', async () => {
    const seen: Array<{ id: string; windowMs: number }> = [];
    _setResendRateLimitStoreForTests({
      hit: async (id, windowMs, now) => {
        seen.push({ id, windowMs });
        return { count: 1, resetAt: now + windowMs };
      },
    });

    await waitForResendSendSlot();
    expect(seen).toEqual([
      { id: RESEND_SEND_BUCKET_ID, windowMs: RESEND_SEND_WINDOW_MS },
    ]);
    expect(RESEND_SEND_BUCKET_ID).toBe('resend-send\u001fglobal');
    expect(RESEND_SEND_BUCKET_ID).not.toContain('\0');
  });
});

describe('waitForResendSendSlot (db backend)', () => {
  it('calls dbHit with the shared bucket id and window', async () => {
    _setResendRateLimitBackendForTests('db');
    const dbHit = vi.spyOn(rateLimit, 'dbHit').mockResolvedValue({
      count: 1,
      resetAt: 1_000_000 + RESEND_SEND_WINDOW_MS,
    });

    _setResendRateLimitClockForTests({
      now: () => 1_000_000,
      sleep: async () => {
        throw new Error('sleep should not run under the limit');
      },
    });

    await waitForResendSendSlot();
    expect(dbHit).toHaveBeenCalledWith(
      RESEND_SEND_BUCKET_ID,
      RESEND_SEND_WINDOW_MS,
      1_000_000
    );
  });

  it('fails open when dbHit throws', async () => {
    _setResendRateLimitBackendForTests('db');
    vi.spyOn(rateLimit, 'dbHit').mockRejectedValue(new Error('neon down'));
    const errorSpy = vi.spyOn(logger, 'logError').mockImplementation(() => {});

    await expect(waitForResendSendSlot()).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalledWith(
      'resend rate limiter backend error — failing open',
      expect.any(Error),
      expect.objectContaining({ backend: 'db' })
    );
  });
});
