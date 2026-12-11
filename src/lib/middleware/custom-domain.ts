/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { enforceEventAccess, resolveEventAccessReference } from "./event-access";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  buildContentSecurityPolicy,
  createCspNonce,
  CSP_NONCE_HEADER,
  CSP_REQUEST_ORIGIN_HEADER,
} from "@/lib/security-headers";
import {
  isPlatformHost,
  mapCustomDomainPath,
  normalizeHostHeader,
  publicServingOrigin,
} from "@/lib/custom-domain-core";
import { nextWithCsp, resolveRequestId, withCspHeader, withRequestId } from "./request-id";

/** Rewrite Event.customDomain hosts while leaving platform hosts unchanged. */
async function rewriteCustomDomainHost(
  req: NextRequest,
): Promise<NextResponse | null> {
  // Routing requires an authority header; a request-URL fallback is metadata only.
  if (!req.headers.has("host") && !req.headers.has("x-forwarded-host")) return null;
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

  const servingOrigin = publicServingOrigin(req);
  if (!servingOrigin) {
    // Malformed forwarding cannot select a domain. A direct platform request
    // can still continue without using any of that metadata.
    const directHeaders = new Headers(req.headers);
    directHeaders.delete("x-forwarded-host");
    directHeaders.delete("x-forwarded-proto");
    const directOrigin = publicServingOrigin({ headers: directHeaders, nextUrl: req.nextUrl });
    if (directOrigin && isPlatformHost(new URL(directOrigin).hostname)) return null;
    return withCspHeader(new NextResponse(null, { status: 400 }), req);
  }
  const host = normalizeHostHeader(new URL(servingOrigin).host);
  if (!host || isPlatformHost(host)) return null;

  try {
    const slug = await resolveEventAccessReference('domain', host);
    if (!slug) return withCspHeader(new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } }), req);

    const mapped = mapCustomDomainPath(pathname, slug);
    const accessResponse = await enforceEventAccess(req, mapped);
    if (accessResponse) return withCspHeader(accessResponse, req);
    if (mapped === pathname) {
      // Still attach a marker header for debugging / SEO helpers.
      const response = nextWithCsp(req);
      response.headers.set("x-event-custom-domain", host);
      response.headers.set("x-event-slug", slug);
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
          h.set(CSP_REQUEST_ORIGIN_HEADER, servingOrigin);
          h.set(CSP_NONCE_HEADER, nonce);
          h.set("Content-Security-Policy", csp);
          h.set("x-event-custom-domain", host);
          h.set("x-event-slug", slug);
          h.set("x-pathname", mapped);
          return h;
        })(),
      },
    });
    response.headers.set(CSP_NONCE_HEADER, nonce);
    response.headers.set("Content-Security-Policy", csp);
    response.headers.set("x-event-custom-domain", host);
    response.headers.set("x-event-slug", slug);
    return withRequestId(response, resolveRequestId(req));
  } catch {
    return null;
  }
}

export {
  rewriteCustomDomainHost,
};
