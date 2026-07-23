/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Helpers for preserving return context across sign-in redirects.
 * Clerk's <SignIn /> reads the `redirect_url` query param after auth.
 */

/** Build `/sign-in?redirect_url=<path+query>` so post-auth lands back here. */
export function buildSignInUrl(
  returnPath: string,
  origin?: string | URL
): string {
  const path = normalizeReturnPath(returnPath);
  const base =
    origin !== undefined
      ? new URL("/sign-in", origin).toString()
      : "/sign-in";
  if (!path || path === "/sign-in" || path.startsWith("/sign-in?")) {
    return base.startsWith("http") ? new URL("/sign-in", origin).pathname : "/sign-in";
  }
  if (base.startsWith("http")) {
    const url = new URL("/sign-in", origin);
    url.searchParams.set("redirect_url", path);
    return url.toString();
  }
  return `/sign-in?redirect_url=${encodeURIComponent(path)}`;
}

/**
 * Absolute unauthenticated URL for Clerk `auth.protect({ unauthenticatedUrl })`.
 * Always includes redirect_url so tokenized links survive the round-trip.
 */
export function buildSignInAbsoluteUrl(
  requestUrl: string | URL,
  returnPathWithSearch: string
): string {
  const path = normalizeReturnPath(returnPathWithSearch);
  const url = new URL("/sign-in", requestUrl);
  if (path && path !== "/sign-in" && !path.startsWith("/sign-in?")) {
    url.searchParams.set("redirect_url", path);
  }
  return url.toString();
}

/** Collapse absolute URLs to path+search; reject open redirects. */
export function normalizeReturnPath(value: string | null | undefined): string {
  if (!value) return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  // Allow only same-origin relative paths (no protocol-relative //evil.com).
  if (trimmed.startsWith("//") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      return `${u.pathname}${u.search}`;
    } catch {
      return "";
    }
  }
  if (!trimmed.startsWith("/")) return "";
  return trimmed;
}
