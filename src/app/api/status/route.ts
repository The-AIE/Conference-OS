/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { NextResponse } from "next/server";
import { isNextControlFlowError } from "@/lib/api-validation";
import { errorResponseFromUnknown } from "@/lib/errors";
import {
  collectSystemStatus,
  httpStatusForReport,
} from "@/lib/status";

/**
 * Expose unauthenticated readiness information for the status page and deeper monitors, probing the
 * database, job heartbeat, and configured services. Keep /api/health as the cheaper liveness check
 * without database access.
 */
export async function GET() {
  try {
    const report = await collectSystemStatus();
    return NextResponse.json(report, {
      status: httpStatusForReport(report),
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

export async function HEAD() {
  try {
    const report = await collectSystemStatus();
    return new NextResponse(null, {
      status: httpStatusForReport(report),
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
