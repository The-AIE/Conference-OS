/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  buildContentSecurityPolicy,
  buildSecurityHeaders,
  PUBLIC_EVENT_HTML_CACHE,
  PUBLIC_MARKETING_ASSET_CACHE,
} from "@/lib/security-headers";

describe("security headers", () => {
  it("emits the standard header set including CSP and frame-ancestors", () => {
    const headers = buildSecurityHeaders();
    const map = Object.fromEntries(headers.map((h) => [h.key, h.value]));

    expect(map["X-Content-Type-Options"]).toBe("nosniff");
    expect(map["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(map["Permissions-Policy"]).toContain("camera=()");
    expect(map["X-Frame-Options"]).toBe("DENY");

    const csp = map["Content-Security-Policy"];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("https://api.dicebear.com");
    expect(csp).toContain("https://*.clerk.accounts.dev");
    expect(csp).toContain("https://js.stripe.com");
    expect(csp).toContain("https://va.vercel-scripts.com");
  });

  it("builds a single CSP string with required directives", () => {
    const csp = buildContentSecurityPolicy();
    expect(csp).toMatch(/script-src[^;]+'self'/);
    expect(csp).toMatch(/img-src[^;]+api\.dicebear\.com/);
    expect(csp).toContain("object-src 'none'");
  });

  it("defines CDN-friendly cache policies for public assets and event HTML", () => {
    expect(PUBLIC_MARKETING_ASSET_CACHE).toContain("s-maxage=");
    expect(PUBLIC_MARKETING_ASSET_CACHE).toContain("stale-while-revalidate=");
    expect(PUBLIC_EVENT_HTML_CACHE).toContain("s-maxage=60");
    expect(PUBLIC_EVENT_HTML_CACHE).toContain("stale-while-revalidate=");
  });
});
