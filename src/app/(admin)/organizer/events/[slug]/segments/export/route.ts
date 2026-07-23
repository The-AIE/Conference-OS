/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { type NextRequest, NextResponse } from "next/server";
import { getCurrentUser, requireAdminApi } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { exportSegmentMembership } from "@/lib/segments-export";

export const dynamic = "force-dynamic";

/**
 * Admin-only, event-scoped CSV export of a SavedSegment's matching
 * registrations. Definition is compiled server-side — the client only
 * supplies segmentId (never a raw Prisma where).
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const denied = await requireAdminApi();
  if (denied) return denied;

  const user = await getCurrentUser();
  if (!user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { slug } = await params;
  const segmentId = request.nextUrl.searchParams.get("segmentId") ?? "";

  const exported = await exportSegmentMembership(prisma, {
    eventSlug: slug,
    segmentId,
    actorId: user.id,
    ip: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
  });

  if (!exported.ok) {
    const status =
      exported.code === "not_found"
        ? 404
        : exported.code === "invalid_definition"
          ? 422
          : 400;
    return NextResponse.json({ error: exported.error }, { status });
  }

  const headers: Record<string, string> = {
    "Cache-Control": "private, no-store, max-age=0",
    "Content-Disposition": `attachment; filename="${exported.filename}"`,
    "Content-Type": "text/csv; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-ConferenceOS-Segment-Id": exported.segmentId,
    "X-ConferenceOS-Export-Limit": String(exported.limit),
    "X-ConferenceOS-Export-Rows": String(exported.rowCount),
    "X-ConferenceOS-Export-Truncated": String(exported.truncated),
  };

  if (exported.truncated) {
    headers.Warning = `299 ConferenceOS "Segment export capped at ${exported.limit} rows; narrow the filters"`;
  }

  return new NextResponse(exported.csv, { status: 200, headers });
}
