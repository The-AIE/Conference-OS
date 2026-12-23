/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Pace every Resend send against the team-wide 10 requests-per-second limit at the shared sendEmail
 * boundary. Over-limit calls wait rather than drop, backend failure fails open, production uses the
 * durable database counter, and other environments default to memory; dynamically import rate-limit
 * internals to avoid pulling server-only Next and database modules into client-reachable bundles.
 */

import type { RateLimitBackend, RateLimitEnv } from '@/lib/rate-limit';
import { logError, logWarn } from '@/lib/logger';

/**
 * Fixed global bucket id. Uses U+001F (unit separator), the same
 * `bucket\u001fsubject` convention as `rate-limit.ts` — NUL (`\0`) is
 * illegal in Postgres UTF-8 and would make every durable increment throw.
 */
export const RESEND_SEND_BUCKET_ID = 'resend-send\u001fglobal';

/** Leave headroom under Resend's real 10/s team-wide cap. */
export const RESEND_SEND_LIMIT = 8;
export const RESEND_SEND_WINDOW_MS = 1000;
const RESET_BUFFER_MS = 50;
const MAX_ATTEMPTS = 15;

type HitFn = (
  id: string,
  windowMs: number,
  now: number
) => Promise<{ count: number; resetAt: number }>;

type Clock = {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

let testBackendOverride: RateLimitBackend | null = null;
let testHitOverride: HitFn | null = null;
let testClockOverride: Clock | null = null;

let memoryCount = 0;
let memoryResetAt = 0;

export async function resolveResendRateLimitBackend(
  env: RateLimitEnv = process.env as RateLimitEnv
): Promise<RateLimitBackend> {
  if (testBackendOverride) return testBackendOverride;
  const explicit = (env.RESEND_RATE_LIMIT_BACKEND || '').trim().toLowerCase();
  if (explicit === 'db') return 'db';
  if (explicit === 'memory') return 'memory';
  const { isRateLimitProductionRuntime } = await import('@/lib/rate-limit');
  return isRateLimitProductionRuntime(env) ? 'db' : 'memory';
}

function memoryHit(
  windowMs: number,
  now: number
): { count: number; resetAt: number } {
  if (memoryResetAt === 0 || now > memoryResetAt) {
    memoryCount = 1;
    memoryResetAt = now + windowMs;
    return { count: memoryCount, resetAt: memoryResetAt };
  }
  memoryCount += 1;
  return { count: memoryCount, resetAt: memoryResetAt };
}

async function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function clock(): Clock {
  return (
    testClockOverride ?? {
      now: () => Date.now(),
      sleep: defaultSleep,
    }
  );
}

/**
 * Wait until this process holds a send slot under the shared 8/s cap.
 * Never throws; never permanently blocks. Fail-open on backend errors
 * and after `MAX_ATTEMPTS` retries.
 */
export async function waitForResendSendSlot(): Promise<void> {
  const backend = await resolveResendRateLimitBackend();
  const { now, sleep } = clock();

  try {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let hit: { count: number; resetAt: number };
      try {
        const at = now();
        if (testHitOverride) {
          hit = await testHitOverride(
            RESEND_SEND_BUCKET_ID,
            RESEND_SEND_WINDOW_MS,
            at
          );
        } else if (backend === 'db') {
          const { dbHit } = await import('@/lib/rate-limit');
          hit = await dbHit(RESEND_SEND_BUCKET_ID, RESEND_SEND_WINDOW_MS, at);
        } else {
          hit = memoryHit(RESEND_SEND_WINDOW_MS, at);
        }
      } catch (err) {
        logError('resend rate limiter backend error — failing open', err, {
          scope: 'resend-rate-limit',
          backend,
        });
        return;
      }

      if (hit.count <= RESEND_SEND_LIMIT) {
        return;
      }

      if (attempt >= MAX_ATTEMPTS) {
        logWarn('resend rate limiter exhausted retries — failing open', {
          scope: 'resend-rate-limit',
          attempts: MAX_ATTEMPTS,
          count: hit.count,
          limit: RESEND_SEND_LIMIT,
        });
        return;
      }

      const waitMs = Math.max(0, hit.resetAt - now()) + RESET_BUFFER_MS;
      await sleep(waitMs);
    }
  } catch (err) {
    logError('resend rate limiter unexpected error — failing open', err, {
      scope: 'resend-rate-limit',
      backend,
    });
  }
}

/** Test-only: clear in-memory bucket and overrides. */
export function _resetResendRateLimitForTests(): void {
  memoryCount = 0;
  memoryResetAt = 0;
  testBackendOverride = null;
  testHitOverride = null;
  testClockOverride = null;
}

/** Test-only: force a backend (memory/db) regardless of env. */
export function _setResendRateLimitBackendForTests(
  backend: RateLimitBackend | null
): void {
  testBackendOverride = backend;
}

/** Test-only: inject a store (failure / dbHit-id assertion tests). */
export function _setResendRateLimitStoreForTests(
  store: { hit: HitFn } | null
): void {
  testHitOverride = store?.hit ?? null;
}

/**
 * Test-only: inject now/sleep so pacing tests do not wait real seconds.
 * Omit to use `Date.now` / `setTimeout` (works with `vi.useFakeTimers()`).
 */
export function _setResendRateLimitClockForTests(next: Clock | null): void {
  testClockOverride = next;
}
