/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * #221: cache policy for static brand and event files shipped in /public.
 * next.config.ts turns these into header rules. Kept out of
 * security-headers.ts, which sits at the repository's file-length limit.
 */

/**
 * File types the asset policies cover (images, SVG, video). Any other file
 * keeps the rule it already had. Lower case, no leading dot.
 */
export const PUBLIC_STATIC_ASSET_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "svg",
  "mp4",
  "webm",
  "mov",
] as const;

/**
 * Unversioned files: a week in the browser, thirty days in shared caches.
 * The file can change in place, so no `immutable`.
 */
export const PUBLIC_STATIC_ASSET_CACHE =
  "public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400";

/**
 * Versioned files: a year, immutable. Once a URL is served with this, its
 * bytes must never change; publish new content at a new versioned name.
 */
export const PUBLIC_VERSIONED_ASSET_CACHE =
  "public, max-age=31536000, immutable";

/** Path prefixes, in Next header-source syntax, that hold these files. */
export const PUBLIC_STATIC_ASSET_PREFIXES = ["/brand", "/events/:eventSlug"];

const extension = `\\.(?:${PUBLIC_STATIC_ASSET_EXTENSIONS.join("|")})`;

/**
 * `v` plus digits, or a hex content hash of 8 to 64 characters. The hash
 * must hold a digit and a letter, so a date stamp such as `20270318` is not
 * read as one.
 */
const versionToken =
  "(?:v\\d+|(?=[0-9a-f]*\\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,64})";

/**
 * Header rules for the static files under `prefix`. Each source ends in a
 * listed extension, so a page route can never take an asset policy. Next
 * matches sources without regard to case, and never sees the query string.
 *
 * A file is versioned when one whole directory below the prefix is `v` plus
 * digits, or when its name ends, before the extension, in a `.` or `-`
 * followed by a version token. The versioned rule comes second because the
 * last matching rule wins.
 */
export function publicStaticAssetHeaderRules(prefix: string) {
  const versioned = `(?:(?:.*/)?v\\d+/.*|.*[.-]${versionToken})${extension}`;
  return [
    {
      source: `${prefix}/:asset(.*${extension})`,
      headers: [{ key: "Cache-Control", value: PUBLIC_STATIC_ASSET_CACHE }],
    },
    {
      source: `${prefix}/:asset(${versioned})`,
      headers: [{ key: "Cache-Control", value: PUBLIC_VERSIONED_ASSET_CACHE }],
    },
  ];
}
