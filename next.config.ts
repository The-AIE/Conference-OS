import type { NextConfig } from "next";
import {
  buildSecurityHeaders,
  PUBLIC_EVENT_HTML_CACHE,
  PUBLIC_MARKETING_ASSET_CACHE,
} from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  /* config options here */

  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "2025.allthingsai.org",
        pathname: "/wp-content/uploads/**",
      },
      {
        protocol: "https",
        hostname: "2026.allthingsai.org",
        pathname: "/wp-content/uploads/**",
      },
      {
        // Demo/dummy avatars + sponsor marks for the space-themed seed data.
        protocol: "https",
        hostname: "api.dicebear.com",
        pathname: "/**",
      },
    ],
  },

  // /admin -> /organizer rename (docs/marketing-site-and-profiles-spec.md
  // §"admin console"): keep old bookmarked/linked /admin URLs working
  // rather than 404ing or bouncing through the auth-gated /setup-required
  // flow. Permanent (308) since this is a real, final rename, not a
  // temporary move — matters for any search engines that indexed /admin.
  async redirects() {
    return [
      { source: "/admin", destination: "/organizer", permanent: true },
      { source: "/admin/:path*", destination: "/organizer/:path*", permanent: true },
      {
        source: "/events/:eventSlug/tickets",
        destination: "/events/:eventSlug/register",
        permanent: true,
      },
    ];
  },

  async headers() {
    const security = buildSecurityHeaders();
    const stagingRobots =
      process.env.NEXT_PUBLIC_APP_ENV === "staging"
        ? [{ key: "X-Robots-Tag", value: "noindex, nofollow" }]
        : [];

    return [
      // Global security headers (and staging noindex).
      {
        source: "/:path*",
        headers: [...security, ...stagingRobots],
      },
      // Public marketing images: long-cache at the CDN edge.
      ...[
        "/hero-space-bg.webp",
        "/hero-space-bg-mobile.webp",
        "/hero-space-bg-opt.webp",
        "/favicon.ico",
        "/sponsors/:path*",
        "/venues/:path*",
      ].map((source) => ({
        source,
        headers: [
          {
            key: "Cache-Control",
            value:
              source === "/favicon.ico"
                ? "public, max-age=86400, stale-while-revalidate=604800"
                : PUBLIC_MARKETING_ASSET_CACHE,
          },
        ],
      })),
      // Public event HTML: short shared cache. Authed variants are excluded
      // by path (no /me, organizer, etc.). Middleware also skips CDN cache
      // when Set-Cookie or demo/ref query params are present.
      {
        source: "/events/:eventSlug",
        headers: [
          { key: "Cache-Control", value: PUBLIC_EVENT_HTML_CACHE },
        ],
      },
      {
        source: "/events/:eventSlug/schedule",
        headers: [
          { key: "Cache-Control", value: PUBLIC_EVENT_HTML_CACHE },
        ],
      },
      {
        source: "/events/:eventSlug/schedule/:path*",
        headers: [
          { key: "Cache-Control", value: PUBLIC_EVENT_HTML_CACHE },
        ],
      },
      {
        source: "/events/:eventSlug/speakers",
        headers: [
          { key: "Cache-Control", value: PUBLIC_EVENT_HTML_CACHE },
        ],
      },
      {
        source: "/events/:eventSlug/sessions",
        headers: [
          { key: "Cache-Control", value: PUBLIC_EVENT_HTML_CACHE },
        ],
      },
      {
        source: "/events/:eventSlug/sponsors",
        headers: [
          { key: "Cache-Control", value: PUBLIC_EVENT_HTML_CACHE },
        ],
      },
      {
        source: "/events/:eventSlug/sponsors/:path*",
        headers: [
          { key: "Cache-Control", value: PUBLIC_EVENT_HTML_CACHE },
        ],
      },
      {
        source: "/events/:eventSlug/tracks",
        headers: [
          { key: "Cache-Control", value: PUBLIC_EVENT_HTML_CACHE },
        ],
      },
      {
        source: "/events/:eventSlug/tracks/:path*",
        headers: [
          { key: "Cache-Control", value: PUBLIC_EVENT_HTML_CACHE },
        ],
      },
      {
        source: "/events/:eventSlug/venue",
        headers: [
          { key: "Cache-Control", value: PUBLIC_EVENT_HTML_CACHE },
        ],
      },
      {
        source: "/events/:eventSlug/recap",
        headers: [
          { key: "Cache-Control", value: PUBLIC_EVENT_HTML_CACHE },
        ],
      },
    ];
  },
};

export default nextConfig;
