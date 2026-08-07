import { isIP } from "node:net";
import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs";
import { withBotId } from "botid/next/config";
import {
  buildSecurityHeaders,
  PUBLIC_EVENT_HTML_CACHE,
  PUBLIC_MARKETING_ASSET_CACHE,
} from "./src/lib/security-headers";

const sentryDsn =
  process.env.SENTRY_DSN?.trim() ||
  process.env.NEXT_PUBLIC_SENTRY_DSN?.trim() ||
  "";

const nextConfig: NextConfig = {
  /* config options here */

  // Forward server DSN to the browser build only when set. The DSN is public
  // by design (it only authorizes event *ingest*, not project admin).
  ...(sentryDsn
    ? {
        env: {
          NEXT_PUBLIC_SENTRY_DSN: sentryDsn,
        },
      }
    : {}),

  images: {
    remotePatterns: [
      {
        // Demo/dummy avatars + sponsor marks for the space-themed seed data.
        protocol: "https",
        hostname: "api.dicebear.com",
        pathname: "/**",
      },
      {
        // UploadThing storage (#1099 in-UI event image uploads). Product
        // infrastructure — every install stores organizer uploads here.
        protocol: "https",
        hostname: "utfs.io",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "*.ufs.sh",
        pathname: "/**",
      },
      // Per-install asset hosts (#1100). Installs serve speaker photos,
      // banners, and sponsor logos from their own hosts; hardcoding any of
      // them here would be install branding in shared code. Each deployment
      // declares its hosts as a comma-separated list, e.g.
      //   IMAGE_REMOTE_HOSTS="allthingsai-org.vercel.app,assets.example.org"
      //
      // Read at BUILD time — remotePatterns is compiled into the app, so
      // changing this variable requires a redeploy, not just a restart.
      //
      // Entries are lowercased because Next matches hostnames case-sensitively
      // while the shape check below is case-insensitive; without this,
      // "Example.com" would pass validation and then silently match nothing.
      // Invalid entries (empty, wildcard, scheme, path, port) are dropped
      // rather than passed through, since a malformed pattern would fail
      // every image on the deployment. Bare IP literals are refused too: this
      // allowlist governs what next/image will fetch and cache server-side, so
      // an address-shaped entry is never a legitimate asset host and would
      // widen SSRF reach toward link-local metadata endpoints.
      ...(process.env.IMAGE_REMOTE_HOSTS ?? "")
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter((h) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h))
        .filter((h) => !isIP(h))
        .map((hostname) => ({
          protocol: "https" as const,
          hostname,
          pathname: "/**",
        })),
    ],
  },

  // /admin -> /organizer rename (docs/marketing-site-and-profiles-spec.md
  // §"admin console"): keep old bookmarked/linked /admin URLs working
  // rather than 404ing or bouncing through the auth-gated /setup-required
  // flow. Permanent (308) since this is a real, final rename, not a
  // temporary move — matters for any search engines that indexed /admin.
  async redirects() {
    // Legacy / retired public paths (#15). Prefer 308 redirects over 404s.
    // Keep in sync with LEGACY_PATH_REDIRECTS in src/lib/not-found-suggestions.ts.
    return [
      { source: "/admin", destination: "/organizer", permanent: true },
      { source: "/admin/:path*", destination: "/organizer/:path*", permanent: true },
      {
        source: "/events/:eventSlug/tickets",
        destination: "/events/:eventSlug/register",
        permanent: true,
      },
      {
        source: "/events/:eventSlug/ticket",
        destination: "/events/:eventSlug/register",
        permanent: true,
      },
      {
        source: "/events/:eventSlug/agenda",
        destination: "/events/:eventSlug/schedule",
        permanent: true,
      },
      // #719: Schedule is the single public session listing surface.
      {
        source: "/events/:eventSlug/sessions",
        destination: "/events/:eventSlug/schedule",
        permanent: true,
      },
      {
        source: "/events/:eventSlug/talks",
        destination: "/events/:eventSlug/schedule",
        permanent: true,
      },
      {
        source: "/events/:eventSlug/speaker",
        destination: "/events/:eventSlug/speakers",
        permanent: true,
      },
      {
        source: "/events/:eventSlug/sponsor",
        destination: "/events/:eventSlug/sponsors",
        permanent: true,
      },
      {
        source: "/events/:eventSlug/volunteer",
        destination: "/events/:eventSlug/volunteers",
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
      // Note: X-Frame-Options DENY is global; middleware deletes it on
      // `/embed/*` and sets CSP frame-ancestors for allowlisted hosts (#137).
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
        "/brand/:path*",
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

// Only apply Sentry webpack/turbopack wiring when a DSN is present so local
// and unconfigured deploys behave identically to pre-Sentry builds.
const sentryWrappedConfig = sentryDsn
  ? withSentryConfig(nextConfig, {
      // Source-map upload is optional — set SENTRY_AUTH_TOKEN + org/project.
      org: process.env.SENTRY_ORG?.trim() || undefined,
      project: process.env.SENTRY_PROJECT?.trim() || undefined,
      authToken: process.env.SENTRY_AUTH_TOKEN?.trim() || undefined,
      silent: !process.env.CI,
      // Avoid widening upload surface / noise when token is absent.
      widenClientFileUpload: false,
      disableLogger: true,
      automaticVercelMonitors: false,
    })
  : nextConfig;

// #951: outermost wrapper — BotID injects its own challenge-proxy rewrites,
// which must survive whatever the Sentry wrapper returns. No-ops when the
// deploy isn't on Vercel / BotID isn't otherwise configured.
const exportedConfig = withBotId(sentryWrappedConfig);

export default exportedConfig;
