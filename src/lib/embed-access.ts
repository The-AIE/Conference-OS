/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Server-side allowlist gate for embeddable widgets (#137).
 *
 * Fail-closed rules:
 * - disabled config → deny
 * - empty allowedDomains AND empty allowedCidrs → deny
 * - domain check: Referer/Origin host must match an exact host or `*.example.com`
 * - CIDR check (optional complement): client IP must fall in an allowed range
 * - if only domains are set, IP alone is not enough; if only CIDRs are set,
 *   Origin/Referer may be absent (non-browser) but IP must match
 * - if both are set, the request must satisfy domain OR cidr (either allowlist
 *   path is sufficient once configured)
 */

export type EmbedAccessInput = {
  enabled: boolean;
  allowedDomains: string[];
  allowedCidrs: string[];
  /** Host from Origin or Referer (no port). */
  requestHost: string | null;
  /** Client IP (v4 or v6), if known. */
  clientIp: string | null;
};

export type EmbedAccessResult =
  | { allowed: true; matchedBy: "domain" | "cidr" }
  | { allowed: false; reason: string };

/** Normalize a domain pattern: lowercase, strip scheme/path/port/trailing dot. */
export function normalizeDomainPattern(raw: string): string | null {
  let value = raw.trim().toLowerCase();
  if (!value) return null;
  value = value.replace(/^https?:\/\//i, "");
  value = value.split("/")[0] ?? value;
  value = value.split("?")[0] ?? value;
  if (value.includes("@")) {
    value = value.slice(value.lastIndexOf("@") + 1);
  }
  // Keep leading `*.` then strip port from the remainder.
  if (value.startsWith("*.")) {
    const rest = value.slice(2);
    const host = rest.includes(":") ? (rest.split(":")[0] ?? rest) : rest;
    const cleaned = host.replace(/\.$/, "");
    if (!cleaned) return null;
    return `*.${cleaned}`;
  }
  if (value.includes(":") && !value.startsWith("[")) {
    value = value.split(":")[0] ?? value;
  }
  value = value.replace(/\.$/, "");
  return value || null;
}

/**
 * Exact host or wildcard subdomain match.
 * `*.example.com` matches `a.example.com` and `a.b.example.com`, not `example.com`.
 */
export function hostMatchesDomainPattern(
  host: string,
  pattern: string,
): boolean {
  const h = normalizeDomainPattern(host);
  const p = normalizeDomainPattern(pattern);
  if (!h || !p) return false;

  if (p.startsWith("*.")) {
    const suffix = p.slice(1); // ".example.com"
    const base = p.slice(2); // "example.com"
    if (h === base) return false;
    return h.endsWith(suffix);
  }
  return h === p;
}

export function hostAllowedByDomains(
  host: string | null,
  allowedDomains: string[],
): boolean {
  if (!host) return false;
  const patterns = allowedDomains
    .map(normalizeDomainPattern)
    .filter((p): p is string => Boolean(p));
  if (patterns.length === 0) return false;
  return patterns.some((p) => hostMatchesDomainPattern(host, p));
}

/** Parse IPv4 dotted quad to 32-bit number, or null. */
export function parseIpv4(ip: string): number | null {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    n = ((n << 8) | octet) >>> 0;
  }
  return n;
}

/**
 * True when `ip` is inside the CIDR. Supports IPv4 CIDRs only for v1
 * (e.g. `203.0.113.0/24` or single host `203.0.113.5/32`).
 * Bare IPv4 without slash is treated as /32.
 */
export function ipv4InCidr(ip: string, cidr: string): boolean {
  const trimmed = cidr.trim();
  if (!trimmed) return false;

  let networkStr: string;
  let prefix: number;
  if (trimmed.includes("/")) {
    const [net, bits] = trimmed.split("/");
    networkStr = net?.trim() ?? "";
    prefix = Number(bits);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  } else {
    networkStr = trimmed;
    prefix = 32;
  }

  const ipNum = parseIpv4(ip);
  const netNum = parseIpv4(networkStr);
  if (ipNum == null || netNum == null) return false;

  if (prefix === 0) return true;
  const mask = prefix === 32 ? 0xffffffff : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

export function ipAllowedByCidrs(
  ip: string | null,
  allowedCidrs: string[],
): boolean {
  if (!ip) return false;
  const ranges = allowedCidrs.map((c) => c.trim()).filter(Boolean);
  if (ranges.length === 0) return false;
  // Strip IPv4-mapped IPv6 prefix if present.
  const normalized = ip.startsWith("::ffff:") ? ip.slice(7) : ip.trim();
  return ranges.some((cidr) => ipv4InCidr(normalized, cidr));
}

/**
 * Fail-closed embed access decision.
 */
export function evaluateEmbedAccess(input: EmbedAccessInput): EmbedAccessResult {
  if (!input.enabled) {
    return { allowed: false, reason: "Embed is disabled" };
  }

  const domains = input.allowedDomains
    .map(normalizeDomainPattern)
    .filter((p): p is string => Boolean(p));
  const cidrs = input.allowedCidrs.map((c) => c.trim()).filter(Boolean);

  // Empty allowlist = deny all.
  if (domains.length === 0 && cidrs.length === 0) {
    return {
      allowed: false,
      reason: "No allowed domains or CIDRs configured (deny by default)",
    };
  }

  if (domains.length > 0 && hostAllowedByDomains(input.requestHost, domains)) {
    return { allowed: true, matchedBy: "domain" };
  }

  if (cidrs.length > 0 && ipAllowedByCidrs(input.clientIp, cidrs)) {
    return { allowed: true, matchedBy: "cidr" };
  }

  if (domains.length > 0 && !input.requestHost) {
    return {
      allowed: false,
      reason: "Missing Origin/Referer host for domain allowlist check",
    };
  }

  return {
    allowed: false,
    reason: "Request host/IP is not on the embed allowlist",
  };
}

/**
 * Build `Content-Security-Policy: frame-ancestors …` sources from allowed domains.
 * Empty list → `'none'` (fail-closed). Wildcards keep the `*.` form HTTPS-less
 * as host sources in CSP2 (`https://*.example.com` and `http://*.example.com`).
 */
export function buildFrameAncestorsCsp(
  allowedDomains: string[],
): string {
  const patterns = allowedDomains
    .map(normalizeDomainPattern)
    .filter((p): p is string => Boolean(p));

  if (patterns.length === 0) {
    return "frame-ancestors 'none'";
  }

  const sources = new Set<string>();
  for (const p of patterns) {
    if (p.startsWith("*.")) {
      const base = p.slice(2);
      sources.add(`https://${p}`);
      sources.add(`http://${p}`);
      // Some browsers treat scheme+host wildcards inconsistently; also allow base host https.
      sources.add(`https://${base}`);
      sources.add(`http://${base}`);
    } else {
      sources.add(`https://${p}`);
      sources.add(`http://${p}`);
    }
  }

  return `frame-ancestors ${Array.from(sources).join(" ")}`;
}

/** Extract hostname from Origin or Referer header value. */
export function hostFromOriginOrReferer(
  origin: string | null | undefined,
  referer: string | null | undefined,
): string | null {
  for (const raw of [origin, referer]) {
    if (!raw?.trim()) continue;
    try {
      const url = new URL(raw);
      const host = url.hostname.toLowerCase().replace(/\.$/, "");
      if (host) return host;
    } catch {
      // bare host?
      const bare = raw.trim().toLowerCase().replace(/^https?:\/\//, "");
      const host = bare.split("/")[0]?.split(":")[0]?.replace(/\.$/, "");
      if (host) return host;
    }
  }
  return null;
}

/**
 * Best-effort client IP from common proxy headers (first hop).
 */
export function clientIpFromHeaders(headers: {
  get(name: string): string | null;
}): string | null {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  return null;
}
