/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared Resend send pacer (#1607).
 *
 * Resend's 10 req/s cap is team-wide, not per caller. Every outbound send
 * already converges on `sendEmail()` in `resend.ts` (Inngest functions and
 * plain server actions alike), so pacing lives here rather than in per-
 * function Inngest `rateLimit` config — that would silently miss any
 * caller that never goes through Inngest.
 *
 * This module is a pacer, not a rejector. Over-limit calls wait for the
 * next window; they are never dropped. Backend errors and exhausted
 * retries fail open (proceed with the send). A slow reminder is
 * acceptable; a lost one is not.
 *
 * Reuses `dbHit` / `RateLimitBucket` from `rate-limit.ts` (no schema
 * change). Does not join that module's public 429 API.
 *
 * Backend selection mirrors `rate-limit.ts`:
 * - Production (`VERCEL_ENV=production` or `NEXT_PUBLIC_APP_ENV=production`)
 *   uses the durable Postgres counter.
 * - Local / test / preview default to an in-memory per-process counter
 *   unless `RESEND_RATE_LIMIT_BACKEND=db` is set.
 *
 * `dbHit`/`isRateLimitProductionRuntime` are loaded via a DYNAMIC import,
 * never a static top-level one. `rate-limit.ts` has its own top-level
 * `import 'server-only'`/`next/headers` — a static import of anything from
 * it pulls that whole module into the bundle graph of every consumer of
 * `sendEmail()` (26+ files), which broke the Turbopack build the moment a
 * caller was reachable from a Pages Router/Client Component path. This is
 * exactly the hazard `rate-limit.ts`'s own `dbHit()` already works around
 * for `@/lib/db` -- same pattern, one module up.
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
