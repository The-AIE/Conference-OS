/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from 'vitest';
import { checkEventAccessRateLimit } from '@/lib/event-access';
import { _resetRateLimitForTests, _setRateLimitBackendForTests, _setRateLimitStoreForTests } from '@/lib/rate-limit';
afterEach(() => { _resetRateLimitForTests(); vi.unstubAllEnvs(); });
it('uses the shared store and fails closed on backend failure (#528)', async () => {
  vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
  _setRateLimitBackendForTests('db');
  _setRateLimitStoreForTests({ hit: async () => { throw new Error('unavailable'); } });
  expect((await checkEventAccessRateLimit('gated:192.0.2.1')).allowed).toBe(false);
});
it('counts the same event/address across callers while isolating other events (#528)', async () => {
  vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
  const hits = new Map<string, number>();
  _setRateLimitStoreForTests({ hit: async (key, windowMs, now) => {
    const count = (hits.get(key) ?? 0) + 1;
    hits.set(key, count);
    return { count, resetAt: now + windowMs };
  } });
  for (let i = 0; i < 10; i++) expect((await checkEventAccessRateLimit('one:192.0.2.1')).allowed).toBe(true);
  expect((await checkEventAccessRateLimit('one:192.0.2.1')).allowed).toBe(false);
  expect((await checkEventAccessRateLimit('two:192.0.2.1')).allowed).toBe(true);
  expect(hits.size).toBe(2);
});
