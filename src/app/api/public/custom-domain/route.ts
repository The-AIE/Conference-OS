/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  isPlatformHost,
  normalizeCustomDomain,
  normalizeHostHeader,
} from "@/lib/custom-domain-core";

export const dynamic = "force-dynamic";

/**
 * Resolve a custom Host header to an event slug for middleware rewrites (#3).
 * Public, cacheable briefly; returns 404 when no mapping exists.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const hostParam =
    url.searchParams.get("host") ??
    request.headers.get("x-forwarded-host") ??
    request.headers.get("host");
  const host = normalizeHostHeader(hostParam);

  if (!host || isPlatformHost(host)) {
    return NextResponse.json(
      { slug: null, host },
      {
        status: 404,
        headers: {
          "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
        },
      },
    );
  }

  const domain = normalizeCustomDomain(host);
  if (!domain) {
    return NextResponse.json({ slug: null, host }, { status: 404 });
  }

  const event = await prisma.event.findUnique({
    where: { customDomain: domain },
    select: { slug: true, status: true },
  });

  if (!event) {
    return NextResponse.json(
      { slug: null, host: domain },
      {
        status: 404,
        headers: {
          "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
        },
      },
    );
  }

  return NextResponse.json(
    { slug: event.slug, host: domain, status: event.status },
    {
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
      },
    },
  );
}
