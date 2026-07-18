/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { requireAdminApi } from "@/lib/auth";
import { csvFilename, toCsv } from "@/lib/reports/csv";
import { parseReportRequest } from "@/lib/reports/request";
import { resolveReport } from "@/lib/reports/resolve";
import { type NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

function toSearchParamBag(searchParams: URLSearchParams) {
  const bag: Record<string, string | string[]> = {};
  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key);
    bag[key] = values.length === 1 ? values[0] : values;
  }
  return bag;
}

/** Admin-only, event-scoped CSV export with validated catalog selectors. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const denied = await requireAdminApi();
  if (denied) return denied;

  const parsed = parseReportRequest(toSearchParamBag(request.nextUrl.searchParams));
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const { slug } = await params;
  const resolved = await resolveReport(slug, parsed.value);
  if (!resolved.ok) {
    return NextResponse.json(
      { error: resolved.error },
      { status: resolved.code === "not_found" ? 404 : 400 }
    );
  }

  const { result } = resolved.value;
  const headers: Record<string, string> = {
    "Cache-Control": "private, no-store, max-age=0",
    "Content-Disposition": `attachment; filename="${csvFilename(
      result.key,
      slug
    )}"`,
    "Content-Type": "text/csv; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-ConferenceOS-Report-Limit": String(result.limit),
    "X-ConferenceOS-Report-Rows": String(result.rowCount),
    "X-ConferenceOS-Report-Truncated": String(result.truncated),
  };
  if (result.truncated) {
    headers.Warning = `299 ConferenceOS "Report capped at ${result.limit} rows; narrow the filters"`;
  }

  return new NextResponse(toCsv(result), { status: 200, headers });
}
