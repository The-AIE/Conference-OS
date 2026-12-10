/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { publicServingOrigin } from "@/lib/custom-domain-core";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  buildContentSecurityPolicy,
  createCspNonce,
  CSP_NONCE_HEADER,
  CSP_REQUEST_ORIGIN_HEADER,
} from "@/lib/security-headers";

/**
 * Correlate logs and API errors with a bounded client/edge request id when present, otherwise
 * generate a UUID.
 */
const REQUEST_ID_HEADER = "x-request-id";

function resolveRequestId(req: NextRequest): string {
  const existing = req.headers.get(REQUEST_ID_HEADER)?.trim();
  if (existing && existing.length > 0 && existing.length <= 128) {
    return existing;
  }
  return crypto.randomUUID();
}

function withRequestId(response: NextResponse, requestId: string): NextResponse {
  response.headers.set(REQUEST_ID_HEADER, requestId);
  return response;
}

/**
 * Forward the per-request CSP nonce so Next.js can stamp framework scripts and attach the matching
 * CSP to the response. Include x-request-id for error correlation.
 */
function nextWithCsp(req: NextRequest): NextResponse {
  const nonce = createCspNonce();
  const csp = buildContentSecurityPolicy({ nonce, pathname: req.nextUrl.pathname });
  const requestId = resolveRequestId(req);
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set(CSP_REQUEST_ORIGIN_HEADER, publicServingOrigin(req) ?? "");
  requestHeaders.set(CSP_NONCE_HEADER, nonce);
  // Next reads CSP from the request during render to attach nonces.
  requestHeaders.set("Content-Security-Policy", csp);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);
  // Expose the pathname to server layouts that enforce route-aware access gates.
  requestHeaders.set("x-pathname", req.nextUrl.pathname);

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set("Content-Security-Policy", csp);
  return withRequestId(response, requestId);
}

/** Attach the same CSP policy to redirects / non-next responses. */
function withCspHeader(response: NextResponse, req: NextRequest): NextResponse {
  // Prefer reusing a nonce already minted on this request if present.
  const existing = req.headers.get(CSP_NONCE_HEADER);
  const nonce = existing && existing.length > 0 ? existing : createCspNonce();
  response.headers.set(
    "Content-Security-Policy",
    buildContentSecurityPolicy({ nonce, pathname: req.nextUrl.pathname }),
  );
  return withRequestId(response, resolveRequestId(req));
}

export {
  nextWithCsp,
  resolveRequestId,
  withCspHeader,
  withRequestId,
};
