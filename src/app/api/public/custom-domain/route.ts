/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { isNextControlFlowError, parseQuery } from "@/lib/api-validation";
import {
  isPlatformHost,
  normalizeCustomDomain,
  normalizeHostHeader,
} from "@/lib/custom-domain-core";
import { prisma } from "@/lib/db";
import { errorResponseFromUnknown } from "@/lib/errors";

const customDomainQuerySchema = z.object({
  host: z.string().optional(),
});

export const dynamic = "force-dynamic";

/**
 * Resolve a custom Host header to an event slug for middleware rewrites (#3).
 * Public, cacheable briefly; returns 404 when no mapping exists.
 */
export async function GET(request: Request) {
  try {
    const parsed = parseQuery(customDomainQuerySchema, request);
    if (parsed instanceof Response) return parsed;
    const hostParam =
      parsed.host ??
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
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
