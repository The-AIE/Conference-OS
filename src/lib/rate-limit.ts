/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared fixed-window in-memory rate limiter for public POST / mutation surfaces.
 *
 * Soft layer only: on serverless each instance has its own Map, so counters
 * reset on cold start / redeploy. That is intentional — prefer no new schema
 * or Redis dependency (issue #94 / Backlog I-7).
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
 * - publicTrack: 60/min — analytics track (higher volume, low cost)
 * - publicApi: 30/min — unauthenticated-facing abuse-prone API POSTs
 *
 * Explicitly NOT covered here (keep domain-specific or skip):
 * - Webhooks (stripe, twilio) — signature-verified; 429 breaks payments/SMS
 * - Authenticated admin routes
 * - MCP route — principal-based limit in mcp/route.ts
 * - Integration OAuth disconnect (session-required admin)
 * - Inngest, health, cron-style endpoints
 * - event-access password gate (checkEventAccessRateLimit — 10/15min)
 * - agent-guardrails chat sliding window (RATE_LIMIT_MAX=15/60s)
 * - v1 API key write routes other than public scholarships apply
 */

import 'server-only';
import { headers } from 'next/headers';
import { NextResponse } from 'next/server';

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  limit: number;
  /** Epoch ms when the current window ends. */
  resetAt: number;
  retryAfterSec: number;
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
};

export type RateLimitPreset =
  | 'publicForm'
  | 'publicSensitive'
  | 'publicBurst'
  | 'publicTrack'
  | 'publicApi';

const DEFAULT_WINDOW_MS = 60_000;

/** Preset limits (per window). */
export const RATE_LIMIT_PRESETS: Record<
  RateLimitPreset,
  { limit: number; windowMs: number }
> = {
  publicForm: { limit: 10, windowMs: DEFAULT_WINDOW_MS },
  publicSensitive: { limit: 5, windowMs: DEFAULT_WINDOW_MS },
  publicBurst: { limit: 20, windowMs: DEFAULT_WINDOW_MS },
  publicTrack: { limit: 60, windowMs: DEFAULT_WINDOW_MS },
  publicApi: { limit: 30, windowMs: DEFAULT_WINDOW_MS },
};

const DEFAULT_LIMIT = RATE_LIMIT_PRESETS.publicForm.limit;

type HitEntry = { count: number; resetAt: number };

/** Composite key → fixed-window counter. */
const hits = new Map<string, HitEntry>();

const MAX_MAP_SIZE = 10_000;

/** Rate limiting is ON unless explicitly disabled. */
export function isRateLimitEnabled(): boolean {
  if (process.env.RATE_LIMIT_DISABLED === 'true') return false;
  if (process.env.RATE_LIMIT_ENABLED === 'false') return false;
  return true;
}

function compositeKey(bucket: string, key: string): string {
  return `${bucket}\0${key}`;
}

function maybeCleanup(now: number): void {
  if (hits.size <= MAX_MAP_SIZE) return;
  for (const [k, entry] of hits) {
    if (now > entry.resetAt) hits.delete(k);
  }
  // If still oversized after expiry cleanup, drop oldest by resetAt.
  if (hits.size > MAX_MAP_SIZE) {
    const sorted = [...hits.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt);
    const toDrop = sorted.length - Math.floor(MAX_MAP_SIZE * 0.75);
    for (let i = 0; i < toDrop; i++) {
      hits.delete(sorted[i][0]);
    }
  }
}

/**
 * Check + consume one hit. Returns allowed:false when over limit.
 * Fail-closed for callers: treat !allowed as 429 / structured error.
 */
export function checkRateLimit(opts: RateLimitOptions): RateLimitResult {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const windowMs = opts.windowMs ?? DEFAULT_WINDOW_MS;
  const now = opts.now ?? Date.now();

  if (!isRateLimitEnabled()) {
    return {
      allowed: true,
      remaining: limit,
      limit,
      resetAt: now + windowMs,
      retryAfterSec: 0,
    };
  }

  const mapKey = compositeKey(opts.bucket, opts.key || 'unknown');
  let entry = hits.get(mapKey);

  if (!entry || now > entry.resetAt) {
    entry = { count: 1, resetAt: now + windowMs };
    hits.set(mapKey, entry);
    maybeCleanup(now);
    return {
      allowed: true,
      remaining: Math.max(0, limit - 1),
      limit,
      resetAt: entry.resetAt,
      retryAfterSec: 0,
    };
  }

  entry.count += 1;
  const allowed = entry.count <= limit;
  const remaining = Math.max(0, limit - entry.count);
  const retryAfterSec = allowed
    ? 0
    : Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

  return {
    allowed,
    remaining,
    limit,
    resetAt: entry.resetAt,
    retryAfterSec,
  };
}

/** Check using a named preset. */
export function checkRateLimitPreset(
  bucket: string,
  key: string,
  preset: RateLimitPreset = 'publicForm',
  now?: number
): RateLimitResult {
  const { limit, windowMs } = RATE_LIMIT_PRESETS[preset];
  return checkRateLimit({ bucket, key, limit, windowMs, now });
}

/**
 * Best-effort IP from NextRequest (or any headers-like object).
 * Prefer first hop of x-forwarded-for, then x-real-ip.
 */
export function clientIpFromRequest(request: {
  headers: { get(name: string): string | null };
}): string {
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
 * NextResponse.json 429 with Retry-After + X-RateLimit-* headers.
 * Never includes stack traces or internal detail.
 */
export function rateLimitResponse(
  result: RateLimitResult,
  message: string = DEFAULT_429_MESSAGE
): NextResponse {
  return NextResponse.json(
    { error: message },
    {
      status: 429,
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
  const result = checkRateLimitPreset(bucket, ip, preset);
  if (result.allowed) return { ok: true };
  return { ok: false, ...rateLimitActionError(result) };
}

/** Test-only: clear all buckets. */
export function _resetRateLimitForTests(): void {
  hits.clear();
}
