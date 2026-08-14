/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from "next/server";
import { isNextControlFlowError } from "@/lib/api-validation";
import { errorResponseFromUnknown } from "@/lib/errors";
import {
  checkRateLimit,
  isRateLimitEnabled,
  resolveRateLimitBackend,
  type RateLimitBackend,
} from "@/lib/rate-limit";

/**
 * Readiness probe for the rate limiter backend (#1257).
 *
 * `/api/health` is deliberately DB-free, so a broken limiter store stayed
 * invisible while every fail-closed endpoint returned 429 for three days.
 * This probe exercises the real limiter path against a synthetic bucket and
 * reports whether the decision came from the store or from the failure path.
 *
 * Returns 503 when the backend is erroring so an uptime monitor pages on it.
 * Public and auth-free (same contract as /api/health); it leaks nothing beyond
 * which backend is selected and whether it is working.
 *
 * The probe itself must never become a load source: each check is a write, so
 * results are cached briefly and concurrent callers share one in-flight check
 * (single flight). A flood therefore costs one upsert per TTL, not per request
 * — and during an outage it costs one logged error per TTL rather than one per
 * request (#1257 review).
 */
export const dynamic = "force-dynamic";

/** High enough that the probe itself is never the thing that gets limited. */
const PROBE_LIMIT = 1_000_000;

/** Fresh enough for a 30–60s uptime monitor, coarse enough to absorb a flood. */
const PROBE_CACHE_MS = 10_000;

type ProbeVerdict = { healthy: boolean; backend: RateLimitBackend };

let cachedVerdict: { at: number; verdict: ProbeVerdict } | null = null;
let inFlight: Promise<ProbeVerdict> | null = null;

async function runProbe(): Promise<ProbeVerdict> {
  const backend = resolveRateLimitBackend();
  const result = await checkRateLimit({
    bucket: "health:rate-limit-probe",
    key: "probe",
    limit: PROBE_LIMIT,
    // Fail open so the probe reports the fault instead of becoming one.
    failOpenOnBackendError: true,
  });
  return { healthy: result.backendError !== true, backend };
}

async function probe(now: number): Promise<ProbeVerdict> {
  if (cachedVerdict && now - cachedVerdict.at < PROBE_CACHE_MS) {
    return cachedVerdict.verdict;
  }
  if (inFlight) return inFlight;

  inFlight = runProbe()
    .then((verdict) => {
      cachedVerdict = { at: Date.now(), verdict };
      return verdict;
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

export async function GET() {
  try {
  // Rate limiting switched off entirely is a deliberate ops state, not a
  // fault — but production should never be in it, so report it as not-ok
  // while keeping the status code out of the pager path.
  if (!isRateLimitEnabled()) {
    return NextResponse.json(
      { ok: false, status: "disabled", backend: resolveRateLimitBackend() },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const { healthy, backend } = await probe(Date.now());

  return NextResponse.json(
    {
      ok: healthy,
      status: healthy ? "healthy" : "degraded",
      backend,
      ...(healthy
        ? {}
        : {
            error: "rate_limit_backend_error",
            detail:
              "The rate limiter store is erroring. Fail-closed endpoints are returning 429 for all traffic.",
          }),
    },
    {
      status: healthy ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    }
  );
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

/** Test-only: drop the memoized verdict so each case probes fresh. */
export function _resetRateLimitProbeCacheForTests(): void {
  cachedVerdict = null;
  inFlight = null;
}
