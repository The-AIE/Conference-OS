/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { NextRequest, NextResponse } from "next/server";
import { CSP_NONCE_HEADER } from "@/lib/security-headers";

/** Paths that are safe to CDN-cache for signed-out visitors. */
function isPublicCacheablePath(pathname: string): boolean {
  if (pathname === "/" || pathname === "/events" || pathname === "/speakers") {
    return true;
  }
  if (!pathname.startsWith("/events/")) return false;
  // Never cache authed / transactional event surfaces.
  const blocked = [
    "/me",
    "/confirmation",
    "/privacy",
    "/register",
    "/review",
    "/verify",
    "/sponsor-claim",
    "/virtual",
    "/cfp",
  ];
  return !blocked.some((segment) => pathname.includes(segment));
}

export function applyPublicCacheHeaders(
  req: NextRequest,
  response: NextResponse
): NextResponse {
  // Skip when this response (or the request) carries personalization cookies.
  if (response.cookies.getAll().length > 0) return response;
  if (req.cookies.get("__session") || req.cookies.get("__client_uat")) {
    return response;
  }
  // Private-event unlock and demo session cookies are per-visitor — never
  // put those responses into a shared CDN cache (P1 cache isolation).
  const cookieNames = req.cookies.getAll().map((c) => c.name);
  if (
    cookieNames.some(
      (n) => n.startsWith("cos_evt_access_") || n === "cos-demo-session"
    )
  ) {
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
  // Demo / referral / UTM landings are per-visitor — do not share-cache.
  const params = req.nextUrl.searchParams;
  if (
    params.has("demo") ||
    params.has("ref") ||
    params.has("utm_source") ||
    params.has("utm_medium") ||
    params.has("utm_campaign") ||
    params.has("gclid") ||
    params.has("gbraid") ||
    params.has("wbraid") ||
    params.has("fbclid") ||
    params.has("msclkid") ||
    params.has("keyword")
  ) {
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
  // Public event HTML / listings only. Sensitive surfaces (confirmation, /me,
  // register, organizer, auth APIs) are not in this allowlist and keep their
  // route-level private,no-store (or default no shared cache).
  if (!isPublicCacheablePath(req.nextUrl.pathname)) return response;

  // Never promote nonce-bearing HTML into the shared CDN cache, checking both CSP_NONCE_HEADER on
  // custom-domain responses and nonce directives embedded in Content-Security-Policy for
  // nextWithCsp(). Run this check after explicit private/no-store branches so nonce handling cannot
  // suppress stronger restrictions for personalized or gated responses.
  if (
    response.headers.get(CSP_NONCE_HEADER) ||
    response.headers.get("Content-Security-Policy")?.includes("'nonce-")
  ) {
    return response;
  }

  response.headers.set(
    "Cache-Control",
    "public, s-maxage=60, stale-while-revalidate=300"
  );
  return response;
}
