/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Build-time origin for NEXT_PUBLIC_APP_URL, and the bootstrap waiver that
 * recognizes the same host. Next inlines NEXT_PUBLIC_* at build time, so a
 * doctor waiver alone does not change the built app.
 *
 * Production and preview both use VERCEL_PROJECT_PRODUCTION_URL. VERCEL_URL
 * is never read, so a preview keeps the production host that
 * resolvePublicAppOrigin already prefers for sitemap and robots.
 */

/**
 * Satisfied only on a Vercel production or preview build that has
 * VERCEL_PROJECT_PRODUCTION_URL. The source string is that variable.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {{ satisfied: boolean, source: string | null }}
 */
export function vercelSuppliesPublicAppUrl(env) {
  if (env.VERCEL !== "1") {
    return { satisfied: false, source: null };
  }
  if (env.VERCEL_ENV !== "production" && env.VERCEL_ENV !== "preview") {
    return { satisfied: false, source: null };
  }
  const host = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (!host) {
    return { satisfied: false, source: null };
  }
  return { satisfied: true, source: "VERCEL_PROJECT_PRODUCTION_URL" };
}

/**
 * Assign NEXT_PUBLIC_APP_URL only when it is unset.
 * Production and preview both use VERCEL_PROJECT_PRODUCTION_URL.
 * Any other VERCEL_ENV, or a missing host, is a no-op. VERCEL_URL is never read.
 *
 * @param {Record<string, string | undefined>} env
 * @param {(line: string) => void} [log]
 * @returns {{ assigned: boolean, source: string | null, value: string | null }}
 */
export function assignNextPublicAppUrl(env, log = console.log) {
  if (env.NEXT_PUBLIC_APP_URL?.trim()) {
    return { assigned: false, source: null, value: null };
  }

  if (env.VERCEL_ENV !== "production" && env.VERCEL_ENV !== "preview") {
    return { assigned: false, source: null, value: null };
  }

  const source = "VERCEL_PROJECT_PRODUCTION_URL";
  const host = env.VERCEL_PROJECT_PRODUCTION_URL?.trim() ?? "";
  if (!host) {
    return { assigned: false, source, value: null };
  }

  const origin = /^https?:\/\//i.test(host)
    ? host.replace(/\/+$/, "")
    : `https://${host}`;
  env.NEXT_PUBLIC_APP_URL = origin;
  log(`[app-url] NEXT_PUBLIC_APP_URL unset; using ${source}`);
  return { assigned: true, source, value: origin };
}
