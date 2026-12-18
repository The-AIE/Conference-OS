/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { execFileSync } from "node:child_process";
import { isIP } from "node:net";
import path from "node:path";
import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { withBotId } from "botid/next/config";
import {
  buildSecurityHeaders,
  PUBLIC_EVENT_HTML_CACHE,
  PUBLIC_MARKETING_ASSET_CACHE,
} from "./src/lib/security-headers";
import {
  PUBLIC_STATIC_ASSET_PREFIXES,
  publicStaticAssetHeaderRules,
} from "./src/lib/public-asset-cache";

/**
 * Prisma 7 emits the client as TypeScript under src/generated/prisma.
 * `@prisma/client` stays the import specifier (201+ call sites); only the
 * package-root specifier is remapped. Subpaths (`/runtime/client`) must
 * keep resolving to the npm package — the generated client imports them.
 *
 * Next lists `@prisma/client` in its default serverExternalPackages, which
 * would Node-require the npm stub that still looks in `.prisma/client`.
 * transpilePackages opts that out so the alias is bundled instead.
 */
const prismaClientShim = path.resolve(process.cwd(), "src/shims/prisma-client.ts");
const prismaClientBrowserShim = path.resolve(
  process.cwd(),
  "src/shims/prisma-client-browser.ts"
);

function applyPrismaClientAlias(
  config: { resolve?: { alias?: unknown } },
  isServer: boolean
) {
  const target = isServer ? prismaClientShim : prismaClientBrowserShim;
  const alias = config.resolve?.alias;
  if (Array.isArray(alias)) {
    config.resolve!.alias = [
      ...alias.filter((entry) => {
        if (!entry || typeof entry !== "object") return true;
        const name = (entry as { name?: string }).name;
        return name !== "@prisma/client" && name !== "@prisma/client$";
      }),
      // Array-form aliases take exact-match via onlyModule, not the
      // object-form "$" suffix (Codex review, #1713).
      { name: "@prisma/client", onlyModule: true, alias: target },
    ];
    return;
  }
  if (alias && typeof alias === "object") {
    const map = alias as Record<string, unknown>;
    delete map["@prisma/client"];
    map["@prisma/client$"] = target;
  }
}

const sentryDsn =
  process.env.SENTRY_DSN?.trim() ||
  process.env.NEXT_PUBLIC_SENTRY_DSN?.trim() ||
  "";

/**
 * Git revision captured while `next build` loads this config. Turbopack and
 * webpack inline `env` values into the bundle, so `next start` cannot swap
 * in a later checkout or a runtime env echo. Empty when git is unavailable;
 * the verification kit then fails closed.
 */
function conferenceOsBuildRevision(): string {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return /^[0-9a-f]{40}$/.test(sha) ? sha : "";
  } catch {
    return "";
  }
}

const conferenceOsBuildRevisionValue = conferenceOsBuildRevision();

const nextConfig: NextConfig = {
  // The dynamic legacy favicon route serves one of these exact local ICO files.
  outputFileTracingIncludes: {
    '/favicon.ico': [
      './public/brand/product-favicon-v1/favicon.ico',
      './public/icons/favicon-default.ico',
    ],
  },
  /* config options here */

  transpilePackages: ["@prisma/client"],
  turbopack: {
    resolveAlias: {
      "@prisma/client": {
        browser: "./src/shims/prisma-client-browser.ts",
        default: "./src/shims/prisma-client.ts",
      },
    },
  },
  webpack: (config, { isServer }) => {
    applyPrismaClientAlias(config, isServer);
    return config;
  },

  // Forward server DSN to the browser build only when set. The DSN is public
  // by design (it only authorizes event *ingest*, not project admin).
  // CONFERENCEOS_BUILD_REVISION is a non-secret build stamp, not a runtime read.
  env: {
    ...(sentryDsn ? { NEXT_PUBLIC_SENTRY_DSN: sentryDsn } : {}),
    CONFERENCEOS_BUILD_REVISION: conferenceOsBuildRevisionValue,
  },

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
      //   IMAGE_REMOTE_HOSTS="cdn.example.org,assets.example.org"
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
        "/brand/:path*",
        "/sponsors/:path*",
        "/venues/:path*",
      ].map((source) => ({
        source,
        headers: [
          {
            key: "Cache-Control",
            value: PUBLIC_MARKETING_ASSET_CACHE,
          },
        ],
      })),
      // #221: static brand and event files. Later rules win, so these sit
      // after the marketing list (to replace its /brand value) and before
      // the event HTML rules (so a page keeps its own value wherever both
      // could match).
      ...PUBLIC_STATIC_ASSET_PREFIXES.flatMap(publicStaticAssetHeaderRules),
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
      bundleSizeOptimizations: { excludeDebugStatements: true },
    })
  : nextConfig;

// #951: outermost wrapper — BotID injects its own challenge-proxy rewrites,
// which must survive whatever the Sentry wrapper returns. No-ops when the
// deploy isn't on Vercel / BotID isn't otherwise configured.
const exportedConfig = withBotId(sentryWrappedConfig);

export default exportedConfig;
