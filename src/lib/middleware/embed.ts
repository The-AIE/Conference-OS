/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  buildFrameAncestorsCsp,
  clientIpFromHeaders,
  evaluateEmbedAccess,
  hostFromOriginOrReferer,
} from "@/lib/embed-access";
import { nextWithCsp, withCspHeader } from "./request-id";

/**
 * Embed routes (#137): allow framing only for configured ancestors.
 * Global CSP uses frame-ancestors 'none'; we replace it for /embed/*.
 * X-Frame-Options DENY from next.config is cleared so CSP can control framing.
 */
function applyEmbedSecurityHeaders(
  response: NextResponse,
  frameAncestorsDirective: string,
): NextResponse {
  const existingCsp = response.headers.get("Content-Security-Policy");
  if (existingCsp) {
    const parts = existingCsp
      .split(";")
      .map((p) => p.trim())
      .filter(Boolean)
      .filter((p) => !p.toLowerCase().startsWith("frame-ancestors"));
    parts.push(frameAncestorsDirective);
    response.headers.set("Content-Security-Policy", parts.join("; "));
  } else {
    response.headers.set("Content-Security-Policy", frameAncestorsDirective);
  }
  response.headers.delete("X-Frame-Options");
  return response;
}

const EMBED_SCHEDULE_PATH =
  /^\/embed\/([^/]+)\/schedule\/?$/;

/**
 * Best-effort middleware gate for embed routes. Full enforcement also runs
 * in the page (DB-backed). Middleware denies when token is present in the
 * edge cache of allowlists via a same-origin public API lookup.
 */
async function handleEmbedRoute(req: NextRequest): Promise<NextResponse | null> {
  const match = EMBED_SCHEDULE_PATH.exec(req.nextUrl.pathname);
  if (!match) return null;

  const token = match[1];
  if (!token || token.length < 16) {
    return withCspHeader(
      new NextResponse("Not found", { status: 404 }),
      req,
    );
  }

  // Look up allowlist via public API so middleware stays free of Prisma/Node.
  let allowedDomains: string[] = [];
  let allowedCidrs: string[] = [];
  let enabled = false;
  try {
    const lookupUrl = new URL(
      `/api/public/embed-access?token=${encodeURIComponent(token)}`,
      req.nextUrl.origin,
    );
    const res = await fetch(lookupUrl, {
      headers: { accept: "application/json" },
      // Avoid caching deny decisions across token rotations for too long.
      next: { revalidate: 30 },
    });
    if (res.ok) {
      const body = (await res.json()) as {
        enabled?: boolean;
        allowedDomains?: string[];
        allowedCidrs?: string[];
      };
      enabled = Boolean(body.enabled);
      allowedDomains = Array.isArray(body.allowedDomains)
        ? body.allowedDomains
        : [];
      allowedCidrs = Array.isArray(body.allowedCidrs) ? body.allowedCidrs : [];
    }
  } catch {
    // Fall through to page-level enforcement if lookup fails.
    const response = nextWithCsp(req);
    return applyEmbedSecurityHeaders(
      response,
      "frame-ancestors 'none'",
    );
  }

  const requestHost = hostFromOriginOrReferer(
    req.headers.get("origin"),
    req.headers.get("referer"),
  );
  const clientIp = clientIpFromHeaders({
    get: (name) => req.headers.get(name),
  });
  const access = evaluateEmbedAccess({
    enabled,
    allowedDomains,
    allowedCidrs,
    requestHost,
    clientIp,
  });

  const frameAncestors = buildFrameAncestorsCsp(
    access.allowed ? allowedDomains : [],
  );

  // Always continue to the page so it can render the authorized schedule or
  // a clear unauthorized state. Middleware only adjusts framing headers.
  const response = nextWithCsp(req);
  return applyEmbedSecurityHeaders(response, frameAncestors);
}

export {
  handleEmbedRoute,
};
