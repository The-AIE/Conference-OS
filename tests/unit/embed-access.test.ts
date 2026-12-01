/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, vi, describe, expect, it } from "vitest";
import {
  buildFrameAncestorsCsp,
  clientIpFromHeaders,
  evaluateEmbedAccess,
  hostAllowedByDomains,
  hostFromOriginOrReferer,
  hostMatchesDomainPattern,
  ipAllowedByCidrs,
  ipv4InCidr,
  normalizeDomainPattern,
  parseIpv4,
} from "@/lib/embed-access";

describe("normalizeDomainPattern", () => {
  it("lowercases and strips scheme/path/port", () => {
    expect(normalizeDomainPattern("HTTPS://Example.COM:443/path")).toBe(
      "example.com",
    );
    expect(normalizeDomainPattern("*.Example.COM.")).toBe("*.example.com");
  });
});

describe("hostMatchesDomainPattern", () => {
  it("matches exact hosts", () => {
    expect(hostMatchesDomainPattern("example.com", "example.com")).toBe(true);
    expect(hostMatchesDomainPattern("www.example.com", "example.com")).toBe(
      false,
    );
  });

  it("matches wildcard subdomains (multi-label)", () => {
    expect(hostMatchesDomainPattern("a.example.com", "*.example.com")).toBe(
      true,
    );
    expect(hostMatchesDomainPattern("a.b.example.com", "*.example.com")).toBe(
      true,
    );
    expect(hostMatchesDomainPattern("example.com", "*.example.com")).toBe(
      false,
    );
    expect(hostMatchesDomainPattern("evil.com", "*.example.com")).toBe(false);
    expect(hostMatchesDomainPattern("example.com.evil.com", "*.example.com")).toBe(
      false,
    );
  });
});

describe("hostAllowedByDomains", () => {
  it("returns false for empty allowlist", () => {
    expect(hostAllowedByDomains("example.com", [])).toBe(false);
  });

  it("matches any listed pattern", () => {
    expect(
      hostAllowedByDomains("partner.example.com", [
        "other.com",
        "*.example.com",
      ]),
    ).toBe(true);
  });
});

describe("CIDR matching", () => {
  it("parses IPv4", () => {
    // >>> 0 keeps the comparison unsigned (JS << on values ≥128 yields signed ints).
    expect(parseIpv4("203.0.113.5")).toBe(
      ((203 << 24) | (0 << 16) | (113 << 8) | 5) >>> 0,
    );
    expect(parseIpv4("999.0.0.1")).toBeNull();
  });

  it("matches /24 and /32", () => {
    expect(ipv4InCidr("203.0.113.10", "203.0.113.0/24")).toBe(true);
    expect(ipv4InCidr("203.0.114.10", "203.0.113.0/24")).toBe(false);
    expect(ipv4InCidr("203.0.113.5", "203.0.113.5")).toBe(true);
    expect(ipv4InCidr("203.0.113.6", "203.0.113.5/32")).toBe(false);
  });

  it("ipAllowedByCidrs handles IPv4-mapped IPv6", () => {
    expect(
      ipAllowedByCidrs("::ffff:203.0.113.9", ["203.0.113.0/24"]),
    ).toBe(true);
  });
});

describe("evaluateEmbedAccess", () => {
  it("denies when disabled", () => {
    const r = evaluateEmbedAccess({
      enabled: false,
      allowedDomains: ["example.com"],
      allowedCidrs: [],
      requestHost: "example.com",
      clientIp: null,
    });
    expect(r.allowed).toBe(false);
  });

  it("denies empty allowlist (fail-closed)", () => {
    const r = evaluateEmbedAccess({
      enabled: true,
      allowedDomains: [],
      allowedCidrs: [],
      requestHost: "example.com",
      clientIp: "1.2.3.4",
    });
    expect(r.allowed).toBe(false);
    if (!r.allowed) {
      expect(r.reason).toMatch(/deny by default/i);
    }
  });

  it("allows exact domain match", () => {
    const r = evaluateEmbedAccess({
      enabled: true,
      allowedDomains: ["partner.example.com"],
      allowedCidrs: [],
      requestHost: "partner.example.com",
      clientIp: null,
    });
    expect(r).toEqual({ allowed: true, matchedBy: "domain" });
  });

  it("allows wildcard domain match", () => {
    const r = evaluateEmbedAccess({
      enabled: true,
      allowedDomains: ["*.example.com"],
      allowedCidrs: [],
      requestHost: "www.example.com",
      clientIp: null,
    });
    expect(r).toEqual({ allowed: true, matchedBy: "domain" });
  });

  it("allows CIDR match when domains empty", () => {
    const r = evaluateEmbedAccess({
      enabled: true,
      allowedDomains: [],
      allowedCidrs: ["203.0.113.0/24"],
      requestHost: null,
      clientIp: "203.0.113.44",
    });
    expect(r).toEqual({ allowed: true, matchedBy: "cidr" });
  });

  it("allows either domain or CIDR when both configured", () => {
    const byIp = evaluateEmbedAccess({
      enabled: true,
      allowedDomains: ["example.com"],
      allowedCidrs: ["10.0.0.0/8"],
      requestHost: "evil.com",
      clientIp: "10.1.2.3",
    });
    expect(byIp).toEqual({ allowed: true, matchedBy: "cidr" });

    const byHost = evaluateEmbedAccess({
      enabled: true,
      allowedDomains: ["example.com"],
      allowedCidrs: ["10.0.0.0/8"],
      requestHost: "example.com",
      clientIp: "8.8.8.8",
    });
    expect(byHost).toEqual({ allowed: true, matchedBy: "domain" });
  });

  it("denies when neither domain nor CIDR matches", () => {
    const r = evaluateEmbedAccess({
      enabled: true,
      allowedDomains: ["example.com"],
      allowedCidrs: ["10.0.0.0/8"],
      requestHost: "evil.com",
      clientIp: "8.8.8.8",
    });
    expect(r.allowed).toBe(false);
  });
});

describe("buildFrameAncestorsCsp", () => {
  it("uses 'none' when empty", () => {
    expect(buildFrameAncestorsCsp([])).toBe("frame-ancestors 'none'");
  });

  it("emits https/http sources for exact and wildcard hosts", () => {
    const csp = buildFrameAncestorsCsp(["example.com", "*.partner.org"]);
    expect(csp.startsWith("frame-ancestors ")).toBe(true);
    expect(csp).toContain("https://example.com");
    expect(csp).toContain("http://example.com");
    expect(csp).toContain("https://*.partner.org");
    expect(csp).not.toContain("frame-ancestors 'none'");
  });
});

describe("header helpers", () => {
  it("parses Origin/Referer host", () => {
    expect(
      hostFromOriginOrReferer("https://www.example.com:443/path", null),
    ).toBe("www.example.com");
    expect(
      hostFromOriginOrReferer(null, "https://partner.test/page"),
    ).toBe("partner.test");
  });

  it("reads client IP from forwarded headers", () => {
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("TRUSTED_PROXY_HOPS", "2");
    const headers = {
      get(name: string) {
        if (name === "x-forwarded-for") return "203.0.113.9, 10.0.0.1";
        return null;
      },
    };
    expect(clientIpFromHeaders(headers)).toBe("203.0.113.9");
  });
});

afterEach(() => vi.unstubAllEnvs());
