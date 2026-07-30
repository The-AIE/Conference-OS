/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  buildContentSecurityPolicy,
  buildSecurityHeaders,
  createCspNonce,
  injectScriptNonces,
  PUBLIC_EVENT_HTML_CACHE,
  PUBLIC_MARKETING_ASSET_CACHE,
  SENSITIVE_SURFACE_CACHE,
} from "@/lib/security-headers";

describe("security headers", () => {
  it("emits the static header set without CSP (CSP is middleware/nonce)", () => {
    const headers = buildSecurityHeaders();
    const map = Object.fromEntries(headers.map((h) => [h.key, h.value]));

    expect(map["X-Content-Type-Options"]).toBe("nosniff");
    expect(map["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(map["Permissions-Policy"]).toContain("camera=()");
    expect(map["X-Frame-Options"]).toBe("DENY");
    expect(map["Strict-Transport-Security"]).toBe(
      "max-age=63072000; includeSubDomains; preload",
    );
    // CSP must not be dual-emitted from next.config (#505).
    expect(map["Content-Security-Policy"]).toBeUndefined();
  });

  it("includes HSTS with preload-ready directives", () => {
    const headers = buildSecurityHeaders();
    const hsts = headers.find((h) => h.key === "Strict-Transport-Security");
    expect(hsts).toBeDefined();
    expect(hsts!.value).toMatch(/max-age=63072000/);
    expect(hsts!.value).toContain("includeSubDomains");
    expect(hsts!.value).toContain("preload");
  });

  it("builds a nonce CSP without script-src unsafe-inline (#505)", () => {
    const nonce = "testNonce+/=Ab12";
    const csp = buildContentSecurityPolicy({ nonce });

    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("https://api.dicebear.com");
    expect(csp).toContain("https://*.clerk.accounts.dev");
    expect(csp).toContain("https://js.stripe.com");
    expect(csp).toContain("https://va.vercel-scripts.com");
    expect(csp).toMatch(/script-src[^;]+'self'/);
    expect(csp).toMatch(
      new RegExp(`script-src[^;]+'nonce-${nonce.replace(/[+/=]/g, "\\$&")}'`),
    );
    expect(csp).toMatch(/script-src[^;]+'strict-dynamic'/);
    expect(csp).toMatch(/img-src[^;]+api\.dicebear\.com/);
    expect(csp).toContain("object-src 'none'");

    // Critical: script-src must not reopen XSS via unsafe-inline.
    const scriptSrc = csp.split(";").find((d) => d.trim().startsWith("script-src"));
    expect(scriptSrc).toBeDefined();
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    // style-src may still use unsafe-inline (Tailwind/theme); out of #505 scope.
    expect(csp).toMatch(/style-src[^;]+'unsafe-inline'/);

    // #628: product brand + seed logos are same-origin; do not widen img-src
    // for CloudFront wordmarks or Wikimedia demo sponsor assets.
    // #684: legacy conference brand hosts stay off img-src (pure shrinkage).
    const imgSrc = csp.split(";").find((d) => d.trim().startsWith("img-src"));
    expect(imgSrc).toBeDefined();
    expect(imgSrc).not.toContain("upload.wikimedia.org");
    expect(imgSrc).not.toContain("d2xsxph8kpxj0f.cloudfront.net");
    expect(imgSrc).not.toContain("allthingsai.org");
    expect(imgSrc).not.toContain("2025.allthingsai.org");
    expect(imgSrc).not.toContain("2026.allthingsai.org");
  });

  it("rejects empty nonce", () => {
    expect(() => buildContentSecurityPolicy({ nonce: "" })).toThrow(/nonce/i);
  });

  it("createCspNonce returns a non-empty base64-ish string", () => {
    const a = createCspNonce();
    const b = createCspNonce();
    expect(a.length).toBeGreaterThanOrEqual(16);
    expect(b.length).toBeGreaterThanOrEqual(16);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });

  it("injectScriptNonces stamps bare script tags only once", () => {
    const html =
      `<script src="https://example.com/a.js"></script>` +
      `<script>alert(1)</script>` +
      `<script nonce="keep-me">ok</script>` +
      `<SCRIPT type="text/javascript">x</SCRIPT>`;
    const out = injectScriptNonces(html, "abc123");
    expect(out).toContain('<script nonce="abc123" src="https://example.com/a.js">');
    expect(out).toContain('<script nonce="abc123">alert(1)</script>');
    expect(out).toContain('<script nonce="keep-me">ok</script>');
    expect(out).toContain('<script nonce="abc123" type="text/javascript">x</SCRIPT>');
    expect(out.match(/nonce="abc123"/g)?.length).toBe(3);
  });

  it("injectScriptNonces is a no-op for empty inputs", () => {
    expect(injectScriptNonces("", "abc")).toBe("");
    expect(injectScriptNonces("<script>x</script>", "")).toBe("<script>x</script>");
  });

  it("defines CDN-friendly cache policies for public assets and event HTML", () => {
    expect(PUBLIC_MARKETING_ASSET_CACHE).toContain("s-maxage=");
    expect(PUBLIC_MARKETING_ASSET_CACHE).toContain("stale-while-revalidate=");
    expect(PUBLIC_EVENT_HTML_CACHE).toContain("s-maxage=60");
    expect(PUBLIC_EVENT_HTML_CACHE).toContain("stale-while-revalidate=");
    // Sensitive surfaces (confirmation, organizer, auth) stay private.
    expect(SENSITIVE_SURFACE_CACHE).toBe("private, no-store");
    expect(SENSITIVE_SURFACE_CACHE).not.toContain("s-maxage");
  });
});
