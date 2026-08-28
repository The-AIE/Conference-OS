/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared fixed-window rate limiter for public POST / mutation surfaces (#94, #688).
 *
 * Backend selection (#688):
 * - Production (`VERCEL_ENV=production` or `NEXT_PUBLIC_APP_ENV=production`)
 *   uses the durable Neon/Postgres bucket store. It never silently falls back
 *   to the in-memory soft limiter.
 * - Local / test / preview default to in-memory (per-instance) unless
 *   `RATE_LIMIT_BACKEND=db` is set.
 * - Explicit `RATE_LIMIT_BACKEND=memory` in production is refused unless
 *   `RATE_LIMIT_ALLOW_MEMORY_IN_PRODUCTION=true` (break-glass only).
 *
 * Fail policy by route class:
 * - public mutations, auth-failure, spend-bearing (AI/email/SMS): fail closed
 *   on backend errors (deny the request).
 * - analytics / low-cost publicTrack: fail open on backend errors (allow)
 *   while still logging the limiter error.
 * - authenticated machine API (MCP principal, etc.): fail open on backend
 *   errors — the caller already passed auth and is revocable (#1264).
 *
 * Trusted client IP (Vercel):
 * Prefer `x-vercel-forwarded-for` (platform-set), then the left-most hop of
 * `x-forwarded-for`, then `x-real-ip`. Untrusted clients can spoof XFF on
 * non-Vercel deployments; production sits behind Vercel.
 *
 * Env gate: rate limiting is ON unless RATE_LIMIT_DISABLED=true or
 * RATE_LIMIT_ENABLED=false. Tests can disable via env or call
 * `_resetRateLimitForTests()` for isolation.
 *
 * Named presets (requests per 60s window unless noted):
 * - publicForm: 10/min — registration, CFP, volunteer, reviews, group order,
 *   transfer, invite claim, session ratings
 * - publicSensitive: 5/min — subscribe, SMS/verify resend, expensive contact paths
 * - publicBurst: 20/min — notify, scholarship, discount validate, PDF, push
 * - publicTrack: 60/min — analytics track (higher volume, low cost; fail-open)
 * - publicApi: 30/min — unauthenticated-facing abuse-prone API POSTs
 * - apiKeyFail: 20/min — failed API-key auth attempts per IP
 * - aiSpend: 15/min — support chat / spend-bearing AI
 * - authenticatedApi: 60/min — authenticated machine API (MCP principal);
 *   fail-open on backend error (principal is identified and revocable; a
 *   monitoring-layer outage must not become a total API outage — #1264)
 *
 * Explicitly NOT covered here (keep domain-specific or skip):
 * - Webhooks (stripe, twilio) — signature-verified; 429 breaks payments/SMS
 * - Authenticated admin routes
 * - Integration OAuth disconnect (session-required admin)
 * - Inngest, health, cron-style endpoints
 * - event-access password gate (checkEventAccessRateLimit — 10/15min)
 * - peer messaging daily caps (message-safety DB counter)
 *
 * Ops: docs/runbooks/rate-limiting.md
 */

import 'server-only';
import { createHash } from 'node:crypto';
import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { logError, logWarn } from '@/lib/logger';

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  limit: number;
  /** Epoch ms when the current window ends. */
  resetAt: number;
  retryAfterSec: number;
  /** Which store produced the decision (for tests/ops). */
  backend?: RateLimitBackend;
  /** True when the decision came from a backend failure path. */
  backendError?: boolean;
};

export type RateLimitOptions = {
  /** Stable bucket name, e.g. "public:register", "public:cfp" */
  bucket: string;
  /** Client IP or other key component */
  key: string;
  /** Max requests in window (default from presets when using helpers) */
  limit?: number;
  /** Window length ms (default 60_000) */
  windowMs?: number;
  now?: number;
  /**
   * When the durable store errors, allow the request (true) or deny (false).
   * Defaults by preset: publicTrack and authenticatedApi fail open;
   * mutations/spend fail closed.
   */
  failOpenOnBackendError?: boolean;
};

export type RateLimitPreset =
  | 'publicForm'
  | 'publicSensitive'
  | 'publicBurst'
  | 'publicTrack'
  | 'publicApi'
  | 'apiKeyFail'
  | 'aiSpend'
  | 'authenticatedApi';

export type RateLimitBackend = 'memory' | 'db';

const DEFAULT_WINDOW_MS = 60_000;

/** Preset limits (per window). */
export const RATE_LIMIT_PRESETS: Record<
  RateLimitPreset,
  { limit: number; windowMs: number; failOpenOnBackendError: boolean }
> = {
  publicForm: { limit: 10, windowMs: DEFAULT_WINDOW_MS, failOpenOnBackendError: false },
  publicSensitive: {
    limit: 5,
    windowMs: DEFAULT_WINDOW_MS,
    failOpenOnBackendError: false,
  },
  publicBurst: {
    limit: 20,
    windowMs: DEFAULT_WINDOW_MS,
    failOpenOnBackendError: false,
  },
  publicTrack: {
    limit: 60,
    windowMs: DEFAULT_WINDOW_MS,
    failOpenOnBackendError: true,
  },
  publicApi: {
    limit: 30,
    windowMs: DEFAULT_WINDOW_MS,
    failOpenOnBackendError: false,
  },
  apiKeyFail: {
    limit: 20,
    windowMs: DEFAULT_WINDOW_MS,
    failOpenOnBackendError: false,
  },
  aiSpend: {
    limit: 15,
    windowMs: DEFAULT_WINDOW_MS,
    failOpenOnBackendError: false,
  },
  /** Authenticated machine API (MCP). Fail open: principal is revocable. */
  authenticatedApi: {
    limit: 60,
    windowMs: DEFAULT_WINDOW_MS,
    failOpenOnBackendError: true,
  },
};

const DEFAULT_LIMIT = RATE_LIMIT_PRESETS.publicForm.limit;

type HitEntry = { count: number; resetAt: number };

/** Composite key → fixed-window counter (memory backend only). */
const hits = new Map<string, HitEntry>();

const MAX_MAP_SIZE = 10_000;

/** Optional injected store for unit tests (overrides backend resolution). */
type RateLimitStore = {
  hit(
    id: string,
    windowMs: number,
    now: number
  ): Promise<{ count: number; resetAt: number }>;
  reset?(): void | Promise<void>;
};

let testStoreOverride: RateLimitStore | null = null;
let testBackendOverride: RateLimitBackend | null = null;
/** Avoid log spam if misconfigured production keeps resolving backend. */
let loggedMemoryRefused = false;

/** Env bag for pure policy helpers (tests pass plain objects). */
export type RateLimitEnv = Record<string, string | undefined>;

/** Rate limiting is ON unless explicitly disabled. */
export function isRateLimitEnabled(
  env: RateLimitEnv = process.env as RateLimitEnv
): boolean {
  if (env.RATE_LIMIT_DISABLED === 'true') return false;
  if (env.RATE_LIMIT_ENABLED === 'false') return false;
  return true;
}

/** True when this process is considered a production runtime for limiter policy. */
export function isRateLimitProductionRuntime(
  env: RateLimitEnv = process.env as RateLimitEnv
): boolean {
  return (
    env.VERCEL_ENV === 'production' ||
    env.NEXT_PUBLIC_APP_ENV === 'production'
  );
}

/**
 * Resolve durable vs soft backend. Production never silently uses memory.
 */
export function resolveRateLimitBackend(
  env: RateLimitEnv = process.env as RateLimitEnv
): RateLimitBackend {
  if (testBackendOverride) return testBackendOverride;

  const explicit = (env.RATE_LIMIT_BACKEND || '').trim().toLowerCase();
  const production = isRateLimitProductionRuntime(env);

  if (explicit === 'memory') {
    if (
      production &&
      env.RATE_LIMIT_ALLOW_MEMORY_IN_PRODUCTION !== 'true'
    ) {
      if (!loggedMemoryRefused) {
        loggedMemoryRefused = true;
        logError(
          'RATE_LIMIT_BACKEND=memory refused in production; using durable db store',
          undefined,
          { scope: 'rate-limit', code: 'RATE_LIMIT_MEMORY_REFUSED' }
        );
      }
      return 'db';
    }
    return 'memory';
  }

  if (explicit === 'db') return 'db';

  // auto
  return production ? 'db' : 'memory';
}

/**
 * Bucket/subject separator (#1257).
 *
 * MUST NOT be NUL: Postgres cannot store 0x00 in a UTF8 text/varchar value and
 * rejects the parameter outright ("invalid byte sequence for encoding UTF8:
 * 0x00"), so every dbHit() threw and every fail-closed caller 429'd. The
 * in-memory Map accepted it, which is why only production broke. U+001F (unit
 * separator) is legal UTF8 and just as unlikely to appear in a bucket name or
 * client IP.
 */
const KEY_SEPARATOR = '\u001f';

/** Longest id we will store, comfortably inside the VARCHAR(256) PK. */
const MAX_KEY_LENGTH = 240;

/**
 * Longest bucket kept in the clear on the hashed path.
 * Worst case is "h:" + 160 + separator + 64 hex = 227, inside MAX_KEY_LENGTH.
 */
const MAX_READABLE_BUCKET_LENGTH = 160;

/**
 * Namespace tags (#1257 review round 2).
 *
 * Readable and hashed ids MUST live in disjoint namespaces. Without a tag,
 * a caller passing the literal subject `h:<digest>` produced byte-for-byte
 * the same id as a different caller whose long subject hashed to `<digest>` —
 * a forgeable counter collision. The leading tag makes that impossible: no
 * readable id and no hashed id can ever be equal.
 */
const KEY_TAG_READABLE = 'r:';
const KEY_TAG_HASHED = 'h:';

/** Unpaired surrogate — not encodable as UTF-8, so Postgres would reject it. */
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * True when a part cannot be stored verbatim.
 *
 * Covers C0 controls (NUL is the one Postgres refuses outright), DEL, the C1
 * range, the separator itself, and malformed Unicode. Anything matching here
 * takes the hashed path instead of being stored raw.
 */
function isUnsafeKeyPart(part: string): boolean {
  for (let i = 0; i < part.length; i++) {
    const code = part.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return LONE_SURROGATE.test(part);
}

/**
 * Collision-safe digest of the whole tuple.
 *
 * Length-prefixed so the encoding is unambiguous, and hashed over UTF-16LE
 * bytes rather than UTF-8: UTF-8 encoding replaces a lone surrogate with
 * U+FFFD, which would map distinct malformed inputs onto one digest.
 */
function tupleDigest(bucket: string, subject: string): string {
  const encoded = `${bucket.length}:${bucket}${subject.length}:${subject}`;
  return createHash('sha256')
    .update(Buffer.from(encoded, 'utf16le'))
    .digest('hex');
}

/**
 * Build the durable bucket id.
 *
 * The happy path stays human-readable in the database. Anything too long, or
 * carrying a character that cannot be stored verbatim, is replaced by a digest
 * of the full tuple rather than being sanitized in place: deleting characters
 * or truncating a digest makes the mapping non-injective, which would let one
 * caller's counter be charged to another (#1257 review).
 *
 * The subject is NOT defaulted anywhere in this module. `checkRateLimit`
 * passes the caller's key through verbatim; substituting "unknown" for an
 * empty key would put an anonymous caller in the same bucket as one whose IP
 * literally resolved to the string "unknown". The IP helpers below return
 * "unknown" explicitly when they cannot determine an address, which is where
 * that decision belongs.
 */
function compositeKey(bucket: string, subject: string): string {
  const raw = `${KEY_TAG_READABLE}${bucket}${KEY_SEPARATOR}${subject}`;

  if (
    raw.length <= MAX_KEY_LENGTH &&
    !isUnsafeKeyPart(bucket) &&
    !isUnsafeKeyPart(subject)
  ) {
    return raw;
  }

  const digest = tupleDigest(bucket, subject);

  // Keep the bucket visible for ops when it is itself storable and short.
  // Never truncate: the digest must survive intact, or ids stop being
  // distinct for distinct inputs (SHA-256 is collision resistant, not
  // injective — truncation throws that assumption away outright).
  // A bucket in this branch contains no separator, so the one-separator form
  // and the bare-digest form stay unambiguous.
  if (
    !isUnsafeKeyPart(bucket) &&
    bucket.length <= MAX_READABLE_BUCKET_LENGTH
  ) {
    return `${KEY_TAG_HASHED}${bucket}${KEY_SEPARATOR}${digest}`;
  }
  return `${KEY_TAG_HASHED}${digest}`;
}

/** Test-only: expose the composite key builder for invariant tests. */
export function _compositeKeyForTests(bucket: string, key: string): string {
  return compositeKey(bucket, key);
}

function maybeCleanup(now: number): void {
  if (hits.size <= MAX_MAP_SIZE) return;
  for (const [k, entry] of hits) {
    if (now > entry.resetAt) hits.delete(k);
  }
  if (hits.size > MAX_MAP_SIZE) {
    const sorted = [...hits.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt);
    const toDrop = sorted.length - Math.floor(MAX_MAP_SIZE * 0.75);
    for (let i = 0; i < toDrop; i++) {
      hits.delete(sorted[i][0]);
    }
  }
}

function memoryHit(
  id: string,
  windowMs: number,
  now: number
): { count: number; resetAt: number } {
  let entry = hits.get(id);
  if (!entry || now > entry.resetAt) {
    entry = { count: 1, resetAt: now + windowMs };
    hits.set(id, entry);
    maybeCleanup(now);
    return { count: entry.count, resetAt: entry.resetAt };
  }
  entry.count += 1;
  return { count: entry.count, resetAt: entry.resetAt };
}

/**
 * Atomic fixed-window increment in Postgres.
 * Window starts on first hit (resetAt = now + windowMs); concurrent first hits
 * serialize via ON CONFLICT so multi-instance counters stay consistent.
 *
 * Exported so other pacers (the Resend send slot in `resend-rate-limit.ts`)
 * can reuse this primitive without duplicating the SQL. Not part of the
 * reject/429 API — callers that want "deny with 429" still go through
 * `checkRateLimit`.
 */
export async function dbHit(
  id: string,
  windowMs: number,
  now: number
): Promise<{ count: number; resetAt: number }> {
  const { prisma } = await import('@/lib/db');
  const resetAtDate = new Date(now + windowMs);
  const nowDate = new Date(now);

  const rows = await prisma.$queryRaw<Array<{ count: number; resetAt: Date }>>`
    INSERT INTO "RateLimitBucket" ("id", "count", "resetAt", "updatedAt")
    VALUES (${id}, 1, ${resetAtDate}, NOW())
    ON CONFLICT ("id") DO UPDATE SET
      "count" = CASE
        WHEN "RateLimitBucket"."resetAt" <= ${nowDate} THEN 1
        ELSE "RateLimitBucket"."count" + 1
      END,
      "resetAt" = CASE
        WHEN "RateLimitBucket"."resetAt" <= ${nowDate} THEN ${resetAtDate}
        ELSE "RateLimitBucket"."resetAt"
      END,
      "updatedAt" = NOW()
    RETURNING "count", "resetAt"
  `;

  const row = rows[0];
  if (!row) {
    throw new Error('RateLimitBucket upsert returned no row');
  }

  const resetAt =
    row.resetAt instanceof Date ? row.resetAt.getTime() : Number(row.resetAt);

  return { count: Number(row.count), resetAt };
}

function resultFromCount(
  count: number,
  limit: number,
  resetAt: number,
  now: number,
  backend: RateLimitBackend
): RateLimitResult {
  const allowed = count <= limit;
  const remaining = Math.max(0, limit - count);
  const retryAfterSec = allowed
    ? 0
    : Math.max(1, Math.ceil((resetAt - now) / 1000));

  if (!allowed) {
    // Sustained rejects surface in logs for monitoring / alerting.
    logWarn('rate_limit_rejected', {
      scope: 'rate-limit',
      code: 'RATE_LIMIT_REJECTED',
      backend,
      limit,
      count,
      retryAfterSec,
    });
  }

  return {
    allowed,
    remaining,
    limit,
    resetAt,
    retryAfterSec,
    backend,
  };
}

function backendFailureResult(
  limit: number,
  windowMs: number,
  now: number,
  failOpen: boolean,
  backend: RateLimitBackend,
  err: unknown,
  bucket: string
): RateLimitResult {
  logError('rate_limit_backend_error', err, {
    scope: 'rate-limit',
    code: 'RATE_LIMIT_BACKEND_ERROR',
    backend,
    failOpen,
    bucket,
  });

  // Fire-and-forget Sentry when configured — never block the request path.
  // Include bucket so fail-open on mcp:principal is distinguishable from
  // fail-closed on publicForm (#1264 / follow-up #1265 alerting).
  void import('@/lib/sentry/capture')
    .then(({ captureException }) =>
      captureException(err, {
        scope: 'rate-limit',
        backend,
        failOpen,
        bucket,
      })
    )
    .catch(() => {
      /* ignore */
    });

  if (failOpen) {
    // Loud, greppable signal independent of Sentry — stable field names for
    // synthetic-monitoring alerting (#1265). Do not rename without updating
    // the follow-up alert.
    logWarn('rate limiter backend failure — failing open', {
      scope: 'rate-limit',
      bucket,
      backend,
      failOpen: true,
    });
    return {
      allowed: true,
      remaining: limit,
      limit,
      resetAt: now + windowMs,
      retryAfterSec: 0,
      backend,
      backendError: true,
    };
  }

  return {
    allowed: false,
    remaining: 0,
    limit,
    resetAt: now + windowMs,
    retryAfterSec: Math.max(1, Math.ceil(windowMs / 1000)),
    backend,
    backendError: true,
  };
}

/**
 * Check + consume one hit. Returns allowed:false when over limit.
 * Fail-closed for mutation callers: treat !allowed as 429 / structured error.
 */
export async function checkRateLimit(
  opts: RateLimitOptions
): Promise<RateLimitResult> {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const windowMs = opts.windowMs ?? DEFAULT_WINDOW_MS;
  const now = opts.now ?? Date.now();
  const failOpen = opts.failOpenOnBackendError === true;

  if (!isRateLimitEnabled()) {
    return {
      allowed: true,
      remaining: limit,
      limit,
      resetAt: now + windowMs,
      retryAfterSec: 0,
      backend: 'memory',
    };
  }

  // Pass the key through verbatim. Substituting "unknown" for an empty key
  // here would put an anonymous caller in the same bucket as one whose IP
  // literally resolved to the string "unknown" (#1257 review round 3).
  // clientIpFromRequest / clientIpFromHeaders already return "unknown"
  // explicitly when they cannot determine an IP.
  const id = compositeKey(opts.bucket, opts.key);
  const backend = resolveRateLimitBackend();

  try {
    let hit: { count: number; resetAt: number };
    if (testStoreOverride) {
      hit = await testStoreOverride.hit(id, windowMs, now);
    } else if (backend === 'db') {
      hit = await dbHit(id, windowMs, now);
    } else {
      hit = memoryHit(id, windowMs, now);
    }
    return resultFromCount(hit.count, limit, hit.resetAt, now, backend);
  } catch (err) {
    // Production durable path: never soft-fallback to memory on error.
    return backendFailureResult(
      limit,
      windowMs,
      now,
      failOpen,
      backend,
      err,
      opts.bucket
    );
  }
}

/** Check using a named preset. */
export async function checkRateLimitPreset(
  bucket: string,
  key: string,
  preset: RateLimitPreset = 'publicForm',
  now?: number
): Promise<RateLimitResult> {
  const { limit, windowMs, failOpenOnBackendError } = RATE_LIMIT_PRESETS[preset];
  return checkRateLimit({
    bucket,
    key,
    limit,
    windowMs,
    now,
    failOpenOnBackendError,
  });
}

/**
 * Best-effort client IP from NextRequest (or any headers-like object).
 * Prefer platform-set x-vercel-forwarded-for, then first hop of
 * x-forwarded-for, then x-real-ip.
 */
export function clientIpFromRequest(request: {
  headers: { get(name: string): string | null };
}): string {
  const vercelFwd = request.headers.get('x-vercel-forwarded-for');
  if (vercelFwd) {
    const first = vercelFwd.split(',')[0]?.trim();
    if (first) return first;
  }
  const fwd = request.headers.get('x-forwarded-for');
  if (fwd) {
    const first = fwd.split(',')[0]?.trim();
    if (first) return first;
  }
  return request.headers.get('x-real-ip')?.trim() || 'unknown';
}

/**
 * Best-effort IP for server actions via next/headers (async).
 * Never throws — returns "unknown" if headers are unavailable.
 */
export async function clientIpFromHeaders(): Promise<string> {
  try {
    const h = await headers();
    const vercelFwd = h.get('x-vercel-forwarded-for');
    if (vercelFwd) {
      const first = vercelFwd.split(',')[0]?.trim();
      if (first) return first;
    }
    const fwd = h.get('x-forwarded-for');
    if (fwd) {
      const first = fwd.split(',')[0]?.trim();
      if (first) return first;
    }
    return h.get('x-real-ip')?.trim() || 'unknown';
  } catch {
    return 'unknown';
  }
}

const DEFAULT_429_MESSAGE = 'Too many requests. Try again in a minute.';

/**
 * Message for a denial the caller did nothing to earn (#1263). The limiter
 * backend failed and the route fails closed, so this is our fault, not theirs.
 */
const LIMITER_UNAVAILABLE_MESSAGE =
  'Rate limiter temporarily unavailable. Try again shortly.';

/**
 * HTTP status for a rate-limit denial (#1263).
 *
 * 429 means "you sent too many requests" — a statement about the caller. When
 * `backendError` is set the caller did nothing wrong: the durable limiter threw
 * and a fail-closed route denied on its behalf. That is a server fault and must
 * be 5xx, or clients (and agents especially) read it as "back off and retry"
 * and spin forever against an outage, while 5xx dashboards stay green. #1257
 * was invisible for exactly this reason.
 */
export function rateLimitStatus(result: RateLimitResult): 429 | 503 {
  return result.backendError ? 503 : 429;
}

/**
 * NextResponse.json 429 (or 503 on limiter failure) with Retry-After +
 * X-RateLimit-* headers. Never includes stack traces or internal detail.
 */
export function rateLimitResponse(
  result: RateLimitResult,
  message?: string
): NextResponse {
  const status = rateLimitStatus(result);
  const body =
    message ??
    (status === 503 ? LIMITER_UNAVAILABLE_MESSAGE : DEFAULT_429_MESSAGE);
  return NextResponse.json(
    { error: body },
    {
      status,
      headers: {
        'Retry-After': String(result.retryAfterSec || 60),
        'X-RateLimit-Limit': String(result.limit),
        'X-RateLimit-Remaining': String(Math.max(0, result.remaining)),
        'X-RateLimit-Reset': String(Math.ceil(result.resetAt / 1000)),
      },
    }
  );
}

/** Structured error payload for server actions when limited. */
export function rateLimitActionError(
  result: RateLimitResult,
  message: string = DEFAULT_429_MESSAGE
): { error: string } {
  void result;
  return { error: message };
}

/**
 * Server-action helper: resolve IP, apply preset, fail closed with
 * `{ ok: false, error }` (no stack traces).
 */
export async function assertPublicActionRateLimit(
  bucket: string,
  preset: RateLimitPreset = 'publicForm'
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ip = await clientIpFromHeaders();
  const result = await checkRateLimitPreset(bucket, ip, preset);
  if (result.allowed) return { ok: true };
  return { ok: false, ...rateLimitActionError(result) };
}

/** Test-only: clear memory buckets and store overrides. */
export function _resetRateLimitForTests(): void {
  hits.clear();
  testStoreOverride = null;
  testBackendOverride = null;
  loggedMemoryRefused = false;
}

/**
 * Test-only alias used by the invoice PDF route suite. Lives here so the
 * production route module does not export a test hook (CONVENTIONS.md §1.6).
 */
export function __resetInvoicePdfRateLimitForTests(): void {
  _resetRateLimitForTests();
}

/** Test-only: force a backend (memory/db) regardless of env. */
export function _setRateLimitBackendForTests(
  backend: RateLimitBackend | null
): void {
  testBackendOverride = backend;
}

/** Test-only: inject a store implementation (for failure/isolation tests). */
export function _setRateLimitStoreForTests(store: RateLimitStore | null): void {
  testStoreOverride = store;
}
