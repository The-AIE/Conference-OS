/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { isNextControlFlowError, parseQuery } from "@/lib/api-validation";
import {
  isPlatformHost,
  normalizeCustomDomain,
  normalizeHostHeader,
} from "@/lib/custom-domain-core";
import { requirePublicEventAccess } from '@/lib/public-event-access';
import { prisma } from "@/lib/db";
import { errorResponseFromUnknown } from "@/lib/errors";

const customDomainQuerySchema = z.object({
  host: z.string().optional(),
});

export const dynamic = "force-dynamic";

/**
 * Resolve a custom Host header to an event slug for middleware rewrites for authorized callers through a
 * non-cacheable lookup. Return 404 when no mapping exists.
 */
export async function GET(request: NextRequest) {
  try {
    const unavailable = new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
    const parsed = parseQuery(customDomainQuerySchema, request);
    if (parsed instanceof Response) return parsed;
    const hostParam =
      parsed.host ??
      request.headers.get("x-forwarded-host") ??
      request.headers.get("host");
    const host = normalizeHostHeader(hostParam);

    if (!host || isPlatformHost(host)) {
      return unavailable;
    }

    const domain = normalizeCustomDomain(host);
    if (!domain) {
      return unavailable;
    }

    const event = await prisma.event.findUnique({
      where: { customDomain: domain },
      select: { slug: true, status: true },
    });

    if (!event) {
      return unavailable;
    }

    const access = await requirePublicEventAccess(request, event.slug);
    if (!access.ok) return access.response.status === 404 ? unavailable : access.response;
    return NextResponse.json(
      { slug: event.slug, host: domain, status: event.status },
      {
        headers: {
          "Cache-Control": "private, no-store",
        },
      },
    );
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
