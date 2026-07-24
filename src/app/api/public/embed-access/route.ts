/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Allowlist snapshot for middleware embed gating (#137).
 * Does not authorize by itself — the page re-checks with Origin/Referer/IP.
 * Token is unguessable; response omits event details.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token")?.trim();
  if (!token || token.length < 16) {
    return NextResponse.json({ error: "invalid token" }, { status: 400 });
  }

  const config = await prisma.embedConfig.findUnique({
    where: { token },
    select: {
      enabled: true,
      allowedDomains: true,
      allowedCidrs: true,
      kind: true,
    },
  });

  if (!config || config.kind !== "SCHEDULE") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  return NextResponse.json(
    {
      enabled: config.enabled,
      allowedDomains: config.allowedDomains,
      allowedCidrs: config.allowedCidrs,
    },
    {
      headers: {
        "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
      },
    },
  );
}
