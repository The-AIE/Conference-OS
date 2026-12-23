/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Share edge-safe custom-domain helpers between middleware routing and Node verification without
 * node:crypto or node:dns dependencies.
 */

import { resolvePublicAppOrigin } from "@/lib/public-app-url";
import { logWarn } from "@/lib/logger";

// Share the latch across module instances in the same process, without request data.
const warningKey = Symbol.for("conference-os.untrusted-forwarding-warning");
const warningState = globalThis as typeof globalThis & { [warningKey]?: boolean };

/** DNS label under which organizers publish the verification TXT value. */
export const CUSTOM_DOMAIN_CHALLENGE_PREFIX = "_conferenceos-challenge";

/** Prefix of the TXT record value (full value is `${prefix}${token}`). */
export const CUSTOM_DOMAIN_TXT_VALUE_PREFIX = "conferenceos-verify=";

const HOSTNAME_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

/**
 * Normalize user input to a stored custom domain, or null if empty/invalid shape.
 * Does not perform DNS or uniqueness checks.
 */
export function normalizeCustomDomain(
  raw: string | null | undefined,
): string | null {
  if (raw == null) return null;
  let value = raw.trim().toLowerCase();
  if (!value) return null;

  value = value.replace(/^https?:\/\//i, "");
  value = value.split("/")[0] ?? value;
  value = value.split("?")[0] ?? value;
  value = value.split("#")[0] ?? value;
  if (value.includes("@")) {
    value = value.slice(value.lastIndexOf("@") + 1);
  }
  if (value.includes(":") && !value.startsWith("[")) {
    value = value.split(":")[0] ?? value;
  }
  value = value.replace(/\.$/, "");

  if (!value || value === "localhost" || value.endsWith(".localhost")) {
    return null;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    return null;
  }
  if (!HOSTNAME_RE.test(value)) {
    return null;
  }
  return value;
}

/** True when the host looks like a ConferenceOS / platform host, not a custom domain. */
export function isPlatformHost(
  host: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const normalized = normalizeHostHeader(host);
  if (!normalized) return true;

  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "127.0.0.1" ||
    normalized === "0.0.0.0" ||
    normalized === "::1"
  ) {
    return true;
  }

  if (normalized.endsWith(".vercel.app") || normalized.endsWith(".now.sh")) {
    return true;
  }

  try {
    const appOrigin = resolvePublicAppOrigin(env);
    const appHost = new URL(appOrigin).hostname.toLowerCase();
    if (appHost && normalized === appHost) return true;
  } catch {
    // ignore
  }

  const appUrl = env.NEXT_PUBLIC_APP_URL?.trim();
  if (appUrl) {
    try {
      const h = new URL(
        appUrl.includes("://") ? appUrl : `https://${appUrl}`,
      ).hostname.toLowerCase();
      if (h && normalized === h) return true;
    } catch {
      // ignore
    }
  }

  return false;
}

/** Strip port from a Host / X-Forwarded-Host header value. */
export function normalizeHostHeader(
  host: string | null | undefined,
): string | null {
  if (!host) return null;
  let value = host.trim().toLowerCase();
  if (!value) return null;
  value = value.split(",")[0]?.trim() ?? value;
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end !== -1) return value.slice(1, end).toLowerCase() || null;
  }
  if (value.includes(":")) {
    value = value.split(":")[0] ?? value;
  }
  value = value.replace(/\.$/, "");
  return value || null;
}

/**
 * Rewrite a request path on a custom domain into the internal
 * `/events/{slug}/...` path. Root `/` maps to `/events/{slug}`.
 */
export function mapCustomDomainPath(
  pathname: string,
  eventSlug: string,
): string {
  const slug = eventSlug.replace(/^\/+|\/+$/g, "");
  if (!slug) return pathname;

  const eventPrefix = `/events/${slug}`;
  if (pathname === eventPrefix || pathname.startsWith(`${eventPrefix}/`)) {
    return pathname;
  }

  if (pathname === "/" || pathname === "") {
    return eventPrefix;
  }
  if (!pathname.startsWith("/")) {
    return `${eventPrefix}/${pathname}`;
  }
  return `${eventPrefix}${pathname}`;
}

/**
 * Absolute origin for an event's public URLs when a custom domain is set.
 */
export function eventPublicOrigin(
  customDomain: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const domain = normalizeCustomDomain(customDomain);
  if (domain) {
    const protocol =
      env.NODE_ENV === "development" && domain.includes("localhost")
        ? "http"
        : "https";
    return `${protocol}://${domain}`;
  }
  return resolvePublicAppOrigin(env);
}

export function customDomainChallengeHostname(domain: string): string {
  const normalized = normalizeCustomDomain(domain);
  if (!normalized) {
    throw new Error("Invalid domain for challenge hostname");
  }
  return `${CUSTOM_DOMAIN_CHALLENGE_PREFIX}.${normalized}`;
}

/** Public authority shared by domain routing and CSP metadata. Proxies must overwrite forwarded headers. */
export function publicServingOrigin(request: { headers: Headers; nextUrl: Pick<URL, 'host' | 'protocol'> }): string | null {
  const hops = process.env.TRUSTED_PROXY_HOPS?.trim() || '0';
  const trustedProxy = process.env.VERCEL === '1' || (/^[1-9]\d*$/.test(hops) && Number.isSafeInteger(Number(hops)));
  if (!trustedProxy && !warningState[warningKey] &&
      (request.headers.has('x-forwarded-host') || request.headers.has('x-forwarded-proto'))) {
    warningState[warningKey] = true;
    try {
      logWarn("Forwarded host/protocol headers ignored: no trusted proxy configured. Custom-domain routing and HTTPS logo self matching may be unavailable. For an isolated trusted proxy chain, set TRUSTED_PROXY_HOPS to its exact positive hop count and overwrite/preserve a single public host and protocol.", {
        code: "untrusted_forwarding_ignored", scope: "public-serving-origin",
      });
    } catch {
      // A diagnostic sink failure must not change routing or origin availability.
    }
  }
  const forwardedHost = trustedProxy ? request.headers.get('x-forwarded-host') : null;
  const host = forwardedHost ?? request.headers.get('host') ?? request.nextUrl.host;
  const protocol = (trustedProxy ? request.headers.get('x-forwarded-proto') : null) ?? request.nextUrl.protocol.slice(0, -1);
  if (!host || /[\s,/@?#\\]/.test(host) || !/^(http|https)$/.test(protocol)) return null;
  // An explicit forwarded authority needs an explicit public protocol too.
  if (trustedProxy && request.headers.has('x-forwarded-host') !== request.headers.has('x-forwarded-proto')) return null;
  try {
    const url = new URL(`${protocol}://${host}`);
    if (url.host.toLowerCase() !== host.toLowerCase() &&
        `${url.hostname}:${protocol === 'https' ? '443' : '80'}`.toLowerCase() !== host.toLowerCase()) return null;
    return url.origin;
  } catch { return null; }
}
