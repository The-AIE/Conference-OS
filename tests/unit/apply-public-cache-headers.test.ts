/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { applyPublicCacheHeaders } from "../../src/middleware";
import { CSP_NONCE_HEADER } from "../../src/lib/security-headers";

const PUBLIC_CACHE =
  "public, s-maxage=60, stale-while-revalidate=300";

describe("applyPublicCacheHeaders (#1169 CSP nonce vs shared cache)", () => {
  it("sets public Cache-Control for a public path with no nonce and no personalization", () => {
    const req = new NextRequest("http://localhost/events");
    const response = NextResponse.next();

    const out = applyPublicCacheHeaders(req, response);

    expect(out.headers.get("Cache-Control")).toBe(PUBLIC_CACHE);
  });

  it("does NOT set public Cache-Control when the response carries CSP_NONCE_HEADER", () => {
    const req = new NextRequest("http://localhost/events");
    const response = NextResponse.next();
    response.headers.set(CSP_NONCE_HEADER, "test-nonce-abc123");

    const out = applyPublicCacheHeaders(req, response);

    const cacheControl = out.headers.get("Cache-Control");
    // Guard must refuse share-caching entirely — not rewrite to a private
    // variant either. Pre-existing Cache-Control (if any) is left alone;
    // NextResponse.next() has none by default.
    expect(cacheControl).toBeNull();
    expect(cacheControl ?? "").not.toContain("public");
    expect(cacheControl ?? "").not.toContain("s-maxage");
  });

  it("does NOT set public Cache-Control when only the CSP header carries a nonce (default nextWithCsp path, no CSP_NONCE_HEADER on response)", () => {
    const req = new NextRequest("http://localhost/events");
    const response = NextResponse.next();
    response.headers.set(
      "Content-Security-Policy",
      "script-src 'self' 'nonce-test-nonce-abc123' 'strict-dynamic'"
    );

    const out = applyPublicCacheHeaders(req, response);

    const cacheControl = out.headers.get("Cache-Control");
    expect(cacheControl).toBeNull();
    expect(cacheControl ?? "").not.toContain("public");
    expect(cacheControl ?? "").not.toContain("s-maxage");
  });

  it("still sets explicit private,no-store for a private-access cookie even when the response also carries a nonce (Codex review: nonce guard must not bypass the stronger private directive)", () => {
    const req = new NextRequest("http://localhost/events", {
      headers: { cookie: "cos_evt_access_abc123=1" },
    });
    const response = NextResponse.next();
    response.headers.set(
      "Content-Security-Policy",
      "script-src 'self' 'nonce-test-nonce-abc123' 'strict-dynamic'"
    );

    const out = applyPublicCacheHeaders(req, response);

    expect(out.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("still sets explicit private,no-store for a demo-session cookie even when the response also carries CSP_NONCE_HEADER", () => {
    const req = new NextRequest("http://localhost/events", {
      headers: { cookie: "cos-demo-session=1" },
    });
    const response = NextResponse.next();
    response.headers.set(CSP_NONCE_HEADER, "test-nonce-abc123");

    const out = applyPublicCacheHeaders(req, response);

    expect(out.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("still refuses public cache for non-public paths even without a nonce", () => {
    const req = new NextRequest("http://localhost/organizer");
    const response = NextResponse.next();

    const out = applyPublicCacheHeaders(req, response);

    expect(out.headers.get("Cache-Control")).toBeNull();
  });
});
