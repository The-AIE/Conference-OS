/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { NextResponse } from "next/server";
import { isNextControlFlowError } from "@/lib/api-validation";
import { errorResponseFromUnknown } from "@/lib/errors";

/**
 * Public liveness probe for monitoring. Must never require auth (#385).
 * Intentionally does not touch the database so deploys stay healthy even
 * when DB connectivity is degraded.
 *
 * The revision header is the build-time `env.CONFERENCEOS_BUILD_REVISION`
 * literal. Direct member access is what the bundler inlines; a runtime env
 * assignment must not be able to restamp a stale `.next`.
 */
function healthHeaders(): Record<string, string> {
  return {
    "Cache-Control": "no-store",
    "x-conferenceos-revision": process.env.CONFERENCEOS_BUILD_REVISION ?? "",
  };
}

export async function GET() {
  try {
    return NextResponse.json(
      { ok: true, status: "healthy" },
      {
        status: 200,
        headers: healthHeaders(),
      }
    );
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

export async function HEAD() {
  try {
    return new NextResponse(null, {
      status: 200,
      headers: healthHeaders(),
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
