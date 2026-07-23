/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from "next/server";
import {
  collectSystemStatus,
  httpStatusForReport,
} from "@/lib/status";

/**
 * Public readiness endpoint for the status page and deeper monitors.
 *
 * Distinct from `/api/health` (cheap liveness, no DB). This route probes the
 * database, reads the DomainEvent job heartbeat, and reports whether key
 * services are configured. Never requires auth (#10, #385).
 */
export async function GET() {
  const report = await collectSystemStatus();
  return NextResponse.json(report, {
    status: httpStatusForReport(report),
    headers: {
      "Cache-Control": "no-store",
    },
  });
}

export async function HEAD() {
  const report = await collectSystemStatus();
  return new NextResponse(null, {
    status: httpStatusForReport(report),
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
