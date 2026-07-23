/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Standard security headers for ConferenceOS responses.
 *
 * CSP is intentionally allowlist-based for known third parties (Clerk, Stripe,
 * analytics pixels, Dicebear demo avatars, Google Fonts, Vercel, UploadThing)
 * so public pages keep working without `'unsafe-eval'` in production.
 */

export type SecurityHeader = { key: string; value: string };

/** Content-Security-Policy value used for all non-API HTML/document responses. */
export function buildContentSecurityPolicy(): string {
  const directives: string[] = [
    "default-src 'self'",
    // Next.js injects small inline boot scripts; Clerk + Stripe load remote JS.
    [
      "script-src",
      "'self'",
      "'unsafe-inline'",
      "https://*.clerk.accounts.dev",
      "https://*.clerk.com",
      "https://clerk.com",
      "https://challenges.cloudflare.com",
      "https://js.stripe.com",
      "https://www.googletagmanager.com",
      "https://www.google-analytics.com",
      "https://connect.facebook.net",
      "https://snap.licdn.com",
      "https://va.vercel-scripts.com",
      "https://vercel.live",
    ].join(" "),
    // Tailwind + runtime theme style tags need 'unsafe-inline'.
    [
      "style-src",
      "'self'",
      "'unsafe-inline'",
      "https://fonts.googleapis.com",
    ].join(" "),
    [
      "img-src",
      "'self'",
      "data:",
      "blob:",
      "https://api.dicebear.com",
      "https://img.clerk.com",
      "https://*.clerk.com",
      "https://*.clerk.accounts.dev",
      "https://2025.allthingsai.org",
      "https://2026.allthingsai.org",
      "https://www.facebook.com",
      "https://www.googletagmanager.com",
      "https://*.public.blob.vercel-storage.com",
      "https://utfs.io",
      "https://*.ufs.sh",
      "https://images.unsplash.com",
    ].join(" "),
    [
      "font-src",
      "'self'",
      "data:",
      "https://fonts.gstatic.com",
    ].join(" "),
    [
      "connect-src",
      "'self'",
      "https://*.clerk.accounts.dev",
      "https://*.clerk.com",
      "https://clerk-telemetry.com",
      "https://api.stripe.com",
      "https://www.google-analytics.com",
      "https://analytics.google.com",
      "https://www.googletagmanager.com",
      "https://region1.google-analytics.com",
      "https://*.facebook.com",
      "https://www.facebook.com",
      "https://px.ads.linkedin.com",
      "https://api.dicebear.com",
      "https://vercel.live",
      "https://vitals.vercel-insights.com",
      "https://*.uploadthing.com",
      "https://utfs.io",
      "wss://*.clerk.accounts.dev",
    ].join(" "),
    [
      "frame-src",
      "'self'",
      "https://*.clerk.accounts.dev",
      "https://*.clerk.com",
      "https://challenges.cloudflare.com",
      "https://js.stripe.com",
      "https://hooks.stripe.com",
      "https://www.facebook.com",
      "https://vercel.live",
    ].join(" "),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ];

  return directives.join("; ");
}

/** Permissions-Policy: disable powerful features the app does not need. */
export const PERMISSIONS_POLICY =
  "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=(), interest-cohort=()";

/**
 * Full set of response headers for document and static asset responses.
 * Applied via next.config `headers()`.
 */
export function buildSecurityHeaders(): SecurityHeader[] {
  return [
    {
      key: "Content-Security-Policy",
      value: buildContentSecurityPolicy(),
    },
    {
      key: "X-Content-Type-Options",
      value: "nosniff",
    },
    {
      key: "Referrer-Policy",
      value: "strict-origin-when-cross-origin",
    },
    {
      key: "Permissions-Policy",
      value: PERMISSIONS_POLICY,
    },
    {
      key: "X-Frame-Options",
      value: "DENY",
    },
  ];
}

/** CDN-friendly cache for public marketing static files under /public. */
export const PUBLIC_MARKETING_ASSET_CACHE =
  "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400";

/**
 * CDN cache for public, signed-out event HTML.
 * Browsers may revalidate; shared caches keep a short fresh window.
 */
export const PUBLIC_EVENT_HTML_CACHE =
  "public, s-maxage=60, stale-while-revalidate=300";
