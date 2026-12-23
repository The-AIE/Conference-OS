/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
 * Exercise the real limiter store with a synthetic bucket and return 503 on backend failure,
 * exposing only its selected backend and health because /api/health is database-free. Brief caching
 * and a shared in-flight check bound both writes and outage logs to one per TTL.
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
