/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { normalizePublicHostname } from './url-validation';

/** Edge-safe check retained for existing script, media and configured-host validation. */
export function isIPv4Literal(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function hostPatternMatches(url: URL, entry: string): boolean {
  const prefix = "https://";
  if (!entry.startsWith(prefix)) return false;
  const authority = entry.slice(prefix.length).toLowerCase();
  const [pattern, port = "443"] = authority.split(":");
  if ((url.port || "443") !== port) return false;
  const hostname = url.hostname.toLowerCase();
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(1);
    return hostname.endsWith(suffix) && hostname.length > suffix.length;
  }
  return hostname === pattern;
}

export function isAllowedHttpsSrc(
  src: string,
  allowedHosts: readonly string[],
): boolean {
  if (!src || /[\s<>"'\\]/.test(src) || /[\u0000-\u001F]/.test(src)) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  if (url.port !== "" && url.port !== "443") return false;
  const hostname = url.hostname.toLowerCase();
  if (!hostname || isIPv4Literal(hostname) || hostname.includes(":")) {
    return false;
  }
  return allowedHosts.some((entry) => hostPatternMatches(url, entry));
}

/** Only public, credential-free HTTPS images can be supplied by an organizer. */
export function imageSourceAllowsUrl(value: string | URL, installOrigin: string, sources: readonly string[]): boolean {
  let url: URL;
  try {
    if (typeof value === "string" &&
        (!/^https:\/\/[^/]/i.test(value) || /[\s<>"'\\\u0000-\u001f\u007f-\u009f]/u.test(value))) return false;
    url = typeof value === "string" ? new URL(value) : value;
    if (url.protocol !== "https:" || url.username || url.password) return false;
    normalizePublicHostname(url, "Organization logo URL");
  } catch {
    return false;
  }
  return sources.some(source => source === "'self'"
    ? url.origin === installOrigin
    : hostPatternMatches(url, source));
}
