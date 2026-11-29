/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { NextResponse } from "next/server";
import { isNextControlFlowError } from "@/lib/api-validation";
import { errorResponseFromUnknown } from "@/lib/errors";

/**
 * Keep the public liveness probe unauthenticated and independent of database health. Read
 * CONFERENCEOS_BUILD_REVISION through direct env member access so the bundler inlines the build
 * revision and runtime environment changes cannot restamp a stale .next build.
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
