/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { configuredPublicOrigin } from "@/lib/speaker-share";

/** Canonical production host when no env origin is configured. */
export const DEFAULT_PUBLIC_APP_ORIGIN =
  "https://conference-os-vercel.vercel.app";

/**
 * Resolve the public site origin for robots/sitemap/canonical/OG URLs.
 *
 * Prefer `NEXT_PUBLIC_APP_URL`, then Vercel-provided hosts. Never fall back to
 * the unresolvable `conference-os.com` placeholder that used to ship in
 * robots.txt.
 */
export type PublicAppEnv = {
  NEXT_PUBLIC_APP_URL?: string;
  VERCEL_PROJECT_PRODUCTION_URL?: string;
  VERCEL_URL?: string;
  VERCEL_ENV?: string;
  NODE_ENV?: string;
};

export function resolvePublicAppOrigin(
  env: PublicAppEnv = process.env
): string {
  const fromAppUrl = configuredPublicOrigin(env.NEXT_PUBLIC_APP_URL);
  if (fromAppUrl) return fromAppUrl;

  const productionHost = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (productionHost) {
    const origin = configuredPublicOrigin(
      productionHost.startsWith("http")
        ? productionHost
        : `https://${productionHost}`
    );
    if (origin) return origin;
  }

  // Prefer production host over per-deployment preview URLs when building
  // sitemap/robots so crawlers don't index ephemeral preview origins.
  if (env.VERCEL_ENV === "production") {
    const deploymentHost = env.VERCEL_URL?.trim();
    if (deploymentHost) {
      const origin = configuredPublicOrigin(
        deploymentHost.startsWith("http")
          ? deploymentHost
          : `https://${deploymentHost}`
      );
      if (origin) return origin;
    }
  }

  if (env.NODE_ENV === "development") {
    return "http://localhost:3000";
  }

  return DEFAULT_PUBLIC_APP_ORIGIN;
}

/** Absolute public URL for a path (leading slash optional). */
export function publicAppUrl(
  path = "/",
  env: PublicAppEnv = process.env
): string {
  const origin = resolvePublicAppOrigin(env);
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (normalized === "/") return origin;
  return `${origin}${normalized}`;
}
