/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from "next/server";

/**
 * Public liveness probe for monitoring. Must never require auth (#385).
 * Intentionally does not touch the database so deploys stay healthy even
 * when DB connectivity is degraded.
 */
export async function GET() {
  return NextResponse.json(
    { ok: true, status: "healthy" },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}

export async function HEAD() {
  return new NextResponse(null, {
    status: 200,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
