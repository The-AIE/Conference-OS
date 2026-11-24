/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  buildContentSecurityPolicy,
  createCspNonce,
  CSP_NONCE_HEADER,
} from "@/lib/security-headers";

/**
 * Correlation id for error logs + API error bodies (#516). Prefer a client-
 * or edge-provided value when present; otherwise mint a UUID.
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
 * Continue the request with a per-request CSP nonce on both the request
 * (so Next.js can stamp framework scripts) and the response (#505).
 * Also injects x-request-id for error correlation (#516).
 */
function nextWithCsp(req: NextRequest): NextResponse {
  const nonce = createCspNonce();
  const csp = buildContentSecurityPolicy({ nonce });
  const requestId = resolveRequestId(req);
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set(CSP_NONCE_HEADER, nonce);
  // Next reads CSP from the request during render to attach nonces.
  requestHeaders.set("Content-Security-Policy", csp);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);
  // Pathname for server layouts that need route-aware gating (#116 access page).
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
    buildContentSecurityPolicy({ nonce }),
  );
  return withRequestId(response, resolveRequestId(req));
}

export {
  nextWithCsp,
  resolveRequestId,
  withCspHeader,
  withRequestId,
};
