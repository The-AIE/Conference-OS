/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from "next/server";
import {
  checkRateLimit,
  isRateLimitEnabled,
  resolveRateLimitBackend,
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
 */
export const dynamic = "force-dynamic";

/** High enough that the probe itself is never the thing that gets limited. */
const PROBE_LIMIT = 1_000_000;

export async function GET() {
  const backend = resolveRateLimitBackend();

  // Rate limiting switched off entirely is a deliberate ops state, not a
  // fault — but it must be visible, not indistinguishable from "healthy".
  if (!isRateLimitEnabled()) {
    return NextResponse.json(
      { ok: true, status: "disabled", backend },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const result = await checkRateLimit({
    bucket: "health:rate-limit-probe",
    key: "probe",
    limit: PROBE_LIMIT,
    // Fail open so the probe reports the fault instead of becoming one.
    failOpenOnBackendError: true,
  });

  const healthy = result.backendError !== true;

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
}
