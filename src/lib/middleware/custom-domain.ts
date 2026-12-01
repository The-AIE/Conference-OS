/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { enforceEventAccess } from "./event-access";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  buildContentSecurityPolicy,
  createCspNonce,
  CSP_NONCE_HEADER,
} from "@/lib/security-headers";
import {
  isPlatformHost,
  mapCustomDomainPath,
  normalizeHostHeader,
} from "@/lib/custom-domain-core";
import { nextWithCsp, resolveRequestId, withCspHeader, withRequestId } from "./request-id";

/** Rewrite Event.customDomain hosts while leaving platform hosts unchanged. */
async function rewriteCustomDomainHost(
  req: NextRequest,
): Promise<NextResponse | null> {
  const host = normalizeHostHeader(
    req.headers.get("x-forwarded-host") ?? req.headers.get("host"),
  );
  if (!host || isPlatformHost(host)) return null;

  // Never rewrite API, static, or auth surfaces through the event path.
  const { pathname } = req.nextUrl;
  if (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/sign-in") ||
    pathname.startsWith("/sign-up") ||
    pathname.startsWith("/embed/") ||
    pathname.startsWith("/organizer")
  ) {
    return null;
  }

  try {
    const lookupUrl = new URL(
      `/api/public/custom-domain?host=${encodeURIComponent(host)}`,
      req.nextUrl.origin,
    );
    const res = await fetch(lookupUrl, {
      headers: { accept: "application/json" },
      next: { revalidate: 60 },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { slug?: string | null };
    if (!body.slug) return null;

    const mapped = mapCustomDomainPath(pathname, body.slug);
    const accessResponse = await enforceEventAccess(req, mapped);
    if (accessResponse) return withCspHeader(accessResponse, req);
    if (mapped === pathname) {
      // Still attach a marker header for debugging / SEO helpers.
      const response = nextWithCsp(req);
      response.headers.set("x-event-custom-domain", host);
      response.headers.set("x-event-slug", body.slug);
      return response;
    }

    const url = req.nextUrl.clone();
    url.pathname = mapped;
    // One nonce for request + response CSP — mismatched nonces block scripts.
    const nonce = createCspNonce();
    const csp = buildContentSecurityPolicy({ nonce });
    const response = NextResponse.rewrite(url, {
      request: {
        headers: (() => {
          const h = new Headers(req.headers);
          h.set(CSP_NONCE_HEADER, nonce);
          h.set("Content-Security-Policy", csp);
          h.set("x-event-custom-domain", host);
          h.set("x-event-slug", body.slug);
          h.set("x-pathname", mapped);
          return h;
        })(),
      },
    });
    response.headers.set(CSP_NONCE_HEADER, nonce);
    response.headers.set("Content-Security-Policy", csp);
    response.headers.set("x-event-custom-domain", host);
    response.headers.set("x-event-slug", body.slug);
    return withRequestId(response, resolveRequestId(req));
  } catch {
    return null;
  }
}

export {
  rewriteCustomDomainHost,
};
