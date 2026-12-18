/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #221: cache lifetime for public static brand and event files.
 *
 * These cases run the real `headers()` export of next.config.ts through the
 * path matcher Next itself builds header routes with (strict, unnamed params
 * removed, case-insensitive), and apply Next's precedence: when several rules
 * set the same header on one path, the last one wins.
 */
import { describe, expect, it } from "vitest";
import type { NextConfig } from "next";
import { NextRequest, NextResponse } from "next/server";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import exportedConfig from "../../next.config";
import { applyPublicCacheHeaders } from "../../src/middleware";
import {
  PUBLIC_STATIC_ASSET_CACHE,
  PUBLIC_STATIC_ASSET_EXTENSIONS,
  PUBLIC_VERSIONED_ASSET_CACHE,
} from "../../src/lib/public-asset-cache";
import {
  PUBLIC_EVENT_HTML_CACHE,
  PUBLIC_MARKETING_ASSET_CACHE,
} from "../../src/lib/security-headers";

type HeaderRule = Awaited<
  ReturnType<NonNullable<NextConfig["headers"]>>
>[number];

/** The exported config may be an object or a (phase, context) function. */
async function loadHeaderRules(): Promise<HeaderRule[]> {
  const exported: unknown = exportedConfig;
  const config = (
    typeof exported === "function"
      ? await exported("phase-production-server", { defaultConfig: {} })
      : exported
  ) as NextConfig;
  if (!config.headers) throw new Error("next.config.ts exports no headers()");
  return config.headers();
}

const rules = await loadHeaderRules();
const matchers = rules.map((rule) =>
  getPathMatch(rule.source, { strict: true, removeUnnamedParams: true }),
);

/** Cache-Control the config gives a URL, or null when no rule sets one. */
function cacheControlFor(url: string): string | null {
  const { pathname } = new URL(url, "http://localhost");
  let value: string | null = null;
  rules.forEach((rule, index) => {
    if (!matchers[index](pathname)) return;
    for (const header of rule.headers) {
      if (header.key.toLowerCase() === "cache-control") value = header.value;
    }
  });
  return value;
}

const EVENT = "/events/example-conf-2026";

/** URL, expected Cache-Control, what the row proves. */
const VERSIONED: Array<[string, string]> = [
  [`${EVENT}/assets/logo-v1.svg`, "hyphen v-token ends the file name"],
  [`${EVENT}/logo.v12.png`, "dot v-token ends the file name"],
  [`${EVENT}/v2/logo.svg`, "whole directory is a v-token"],
  [`${EVENT}/media/v3/reel/sizzle.mp4`, "v-token directory above a nested file"],
  [`${EVENT}/feature.0123abcd.webp`, "eight-character hash after a dot"],
  [`${EVENT}/feature-0123abcd.webp`, "eight-character hash after a hyphen"],
  [`${EVENT}/feature.${"0123abcd".repeat(8)}.webp`, "sixty-four character hash"],
  ["/brand/v2/logo.svg", "brand: whole directory is a v-token"],
  ["/brand/navigation-sky-v2.svg", "brand: a file shipped today"],
  ["/brand/mark.0123abcd.svg", "brand: hash after a dot"],
  ["/brand/LOGO-V1.SVG", "matching ignores case, as Next does"],
];

const UNVERSIONED: Array<[string, string]> = [
  [`${EVENT}/logo.svg`, "plain event file"],
  [`${EVENT}/keynotes/opening-keynote.mp4`, "nested event video"],
  [`${EVENT}/assets/logo.svg`, "plain nested event file"],
  [`${EVENT}/assets/logo.svg?v=1`, "a query string never versions a file"],
  [`${EVENT}/assets/logo-v.svg`, "v with no digits"],
  [`${EVENT}/assets/logo-v1-old.svg`, "v-token is not the last token"],
  [`${EVENT}/assets/logo.123abcd.svg`, "seven hex characters"],
  [`${EVENT}/assets/logo.${"0123abcd".repeat(8)}0.svg`, "sixty-five hex characters"],
  [`${EVENT}/assets/logo.0123abcg.svg`, "not hex"],
  [`${EVENT}/assets/poster-20270318.jpg`, "a date stamp is not a hash"],
  [`${EVENT}/assets/mark-deadbeef.svg`, "letters only is not a hash"],
  [`${EVENT}/assets/logov1.svg`, "v-token with no delimiter"],
  [`${EVENT}/v2.svg`, "a bare v-token file name is not a directory"],
  [`${EVENT}/xv2/logo.svg`, "directory only ends in a v-token"],
  [`${EVENT}/v2x/logo.svg`, "directory only starts with a v-token"],
  ["/events/v2/logo.svg", "an event slug is not a version directory"],
  ["/brand/product-horizontal.svg", "brand: plain file shipped today"],
  ["/brand/product-favicon-v1/favicon.svg", "brand: directory only ends in a v-token"],
];

describe("static asset cache rules in next.config.ts (#221)", () => {
  it("defines the two policies and the covered file types exactly", () => {
    expect(PUBLIC_STATIC_ASSET_CACHE).toBe(
      "public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400",
    );
    expect(PUBLIC_VERSIONED_ASSET_CACHE).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(PUBLIC_STATIC_ASSET_EXTENSIONS.join(" ")).toBe(
      "png jpg jpeg gif webp avif svg mp4 webm mov",
    );
  });

  it.each(VERSIONED)("versioned: %s (%s)", (url) => {
    expect(cacheControlFor(url)).toBe(PUBLIC_VERSIONED_ASSET_CACHE);
  });

  it.each(UNVERSIONED)("unversioned: %s (%s)", (url) => {
    const value = cacheControlFor(url);
    expect(value).toBe(PUBLIC_STATIC_ASSET_CACHE);
    expect(value).not.toContain("immutable");
    expect(value).not.toContain("max-age=31536000");
  });

  it.each(PUBLIC_STATIC_ASSET_EXTENSIONS)(
    "covers .%s under both prefixes",
    (extension) => {
      expect(cacheControlFor(`/brand/file.${extension}`)).toBe(
        PUBLIC_STATIC_ASSET_CACHE,
      );
      expect(cacheControlFor(`${EVENT}/file.${extension}`)).toBe(
        PUBLIC_STATIC_ASSET_CACHE,
      );
      expect(cacheControlFor(`${EVENT}/file-v1.${extension}`)).toBe(
        PUBLIC_VERSIONED_ASSET_CACHE,
      );
    },
  );

  it.each(["html", "json", "js", "css", "ico", "ics", "pdf", "txt", "woff2", "bin"])(
    "leaves .%s alone, versioned name or not",
    (extension) => {
      for (const name of ["file", "file-v1", "file.0123abcd"]) {
        expect(cacheControlFor(`${EVENT}/${name}.${extension}`)).toBeNull();
        expect(cacheControlFor(`/brand/${name}.${extension}`)).toBe(
          PUBLIC_MARKETING_ASSET_CACHE,
        );
      }
      expect(cacheControlFor(`/brand/v2/file.${extension}`)).toBe(
        PUBLIC_MARKETING_ASSET_CACHE,
      );
    },
  );

  it("keeps every event HTML rule on the event HTML policy", () => {
    const htmlSources = rules
      .filter((rule) =>
        rule.headers.some((header) => header.value === PUBLIC_EVENT_HTML_CACHE),
      )
      .map((rule) => rule.source);
    expect(htmlSources).toContain("/events/:eventSlug");
    expect(htmlSources).toContain("/events/:eventSlug/schedule");
    for (const source of htmlSources) {
      const base = source
        .replace(":eventSlug", "example-conf-2026")
        .replace("/:path*", "");
      expect(cacheControlFor(base)).toBe(PUBLIC_EVENT_HTML_CACHE);
      if (!source.endsWith("/:path*")) continue;
      // A nested page keeps the HTML policy even when its last segment looks
      // like a versioned asset: the HTML rules sit after the asset rules.
      expect(cacheControlFor(`${base}/abc123`)).toBe(PUBLIC_EVENT_HTML_CACHE);
      expect(cacheControlFor(`${base}/logo-v1.svg`)).toBe(
        PUBLIC_EVENT_HTML_CACHE,
      );
    }
  });

  it.each([
    `${EVENT}/register`,
    `${EVENT}/me`,
    `${EVENT}/confirmation`,
    `${EVENT}/c/about`,
    `${EVENT}/speakers/abc123`,
    `${EVENT}/calendar.ics`,
    `${EVENT}/sponsors/prospectus/pdf`,
    "/events",
    "/organizer/events/example-conf-2026/media",
  ])("gives no asset policy to the page %s", (url) => {
    const value = cacheControlFor(url);
    expect(value).not.toBe(PUBLIC_STATIC_ASSET_CACHE);
    expect(value).not.toBe(PUBLIC_VERSIONED_ASSET_CACHE);
  });

  it("leaves the other marketing rules on their current value", () => {
    for (const url of [
      "/hero-space-bg.webp",
      "/hero-space-bg-mobile.webp",
      "/hero-space-bg-opt.webp",
      "/sponsors/space-jam/logo.svg",
      "/sponsors/space-jam/logo-v1.svg",
      "/venues/orbital-assembly-hall/hall.webp",
      "/brand/conferenceos-favicon.ico",
      "/brand/product-favicon-v1/favicon.ico",
    ]) {
      expect(cacheControlFor(url)).toBe(PUBLIC_MARKETING_ASSET_CACHE);
    }
  });

  it("sets an asset policy only from the two asset prefixes", () => {
    const assetSources = rules
      .filter((rule) =>
        rule.headers.some(
          (header) =>
            header.value === PUBLIC_STATIC_ASSET_CACHE ||
            header.value === PUBLIC_VERSIONED_ASSET_CACHE,
        ),
      )
      .map((rule) => rule.source);
    expect(assetSources).toHaveLength(4);
    for (const source of assetSources) {
      expect(source).toMatch(/^\/(?:brand|events\/:eventSlug)\/:asset\(/);
    }
  });
});

/**
 * Event files also pass through middleware (its matcher takes every
 * /events path), and a header set there replaces the config value. These
 * cases pin what middleware does to an event file request.
 */
describe("middleware and static event files (#221)", () => {
  const ASSET_URL = `http://localhost${EVENT}/assets/logo-v1.svg`;
  const NONCE_CSP = "script-src 'self' 'nonce-test-nonce-abc123'";

  function passThrough(): NextResponse {
    const response = NextResponse.next();
    response.headers.set("Content-Security-Policy", NONCE_CSP);
    return response;
  }

  it("sets no Cache-Control on the nonce-bearing pass-through, so the config value stands", () => {
    const out = applyPublicCacheHeaders(new NextRequest(ASSET_URL), passThrough());
    expect(out.headers.get("Cache-Control")).toBeNull();
  });

  it("still forces private, no-store for a visitor holding an event access cookie", () => {
    const req = new NextRequest(ASSET_URL, {
      headers: { cookie: "cos_evt_access_example=1" },
    });
    const out = applyPublicCacheHeaders(req, passThrough());
    expect(out.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("still forces private, no-store when the URL carries a campaign parameter", () => {
    const req = new NextRequest(`${ASSET_URL}?utm_source=newsletter`);
    const out = applyPublicCacheHeaders(req, passThrough());
    expect(out.headers.get("Cache-Control")).toBe("private, no-store");
  });
});
