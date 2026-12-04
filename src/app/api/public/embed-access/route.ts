/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { isNextControlFlowError, parseQuery } from "@/lib/api-validation";
import { prisma } from "@/lib/db";
import { errorResponse, errorResponseFromUnknown } from "@/lib/errors";

const embedAccessQuerySchema = z.object({
  token: z.string().trim().min(16),
});

export const dynamic = "force-dynamic";

/**
 * Provide a middleware allowlist snapshot keyed by an unguessable embed token without event
 * details. The page must still authorize against Origin, Referer, and IP because the snapshot alone
 * grants no access.
 */
export async function GET(request: Request) {
  try {
    const parsed = parseQuery(embedAccessQuerySchema, request, {
      message: "invalid token",
    });
    if (parsed instanceof Response) return parsed;
    const token = parsed.token;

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
      return errorResponse("ERR_API_002", { message: "not found" });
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
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
