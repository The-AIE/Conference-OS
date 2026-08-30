/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Per-event favicon helpers (#746, #843).
 *
 * No schema: the favicon is derived from Event.logoUrl at request time via
 * `icon.tsx` / `apple-icon.tsx` ImageResponse routes. When logo is unset,
 * fall back to a letter mark. Site-wide Organization.faviconUrl is separate
 * (homepage / root layout) and must be **overridden** on event segments —
 * Next only applies leaf file-based icons when no ancestor set `metadata.icons`
 * (#843).
 */

/** Browser tab favicon size. */
export const FAVICON_SIZE_32 = 32;
/** Apple touch / iOS home-screen. */
export const FAVICON_SIZE_APPLE = 180;
/** PWA / Android chrome. */
export const FAVICON_SIZE_192 = 192;
export const FAVICON_SIZE_512 = 512;

export const EVENT_ICON_SIZES = [
  FAVICON_SIZE_32,
  FAVICON_SIZE_192,
  FAVICON_SIZE_512,
] as const;

export type EventIconSize = (typeof EVENT_ICON_SIZES)[number];

/** Descriptor shape matching Next.js Metadata icons (no next import). */
export type EventIconDescriptor = {
  url: string;
  sizes?: string;
  type?: string;
};

/**
 * Metadata.icons payload for `/events/[eventSlug]/**`.
 *
 * Points at the segment's dynamic ImageResponse routes so event pages do not
 * inherit Organization.faviconUrl from the root layout. Paths follow Next's
 * generateImageMetadata convention: `/events/{slug}/icon/{id}` and
 * `/events/{slug}/apple-icon`.
 *
 * Those files live at `src/app/events/[eventSlug]/`, outside any `(group)`,
 * because Next suffixes metadata routes with a parent-path hash when a route
 * group is in the tree (`icon-9d2qa4`). The Branding preview and this helper
 * both emit the unhashed URLs; keep the files where those URLs resolve (#1752).
 */
export function buildEventSegmentIcons(eventSlug: string): {
  icon: EventIconDescriptor[];
  apple: EventIconDescriptor[];
  shortcut: EventIconDescriptor[];
} {
  const slug = eventSlug.trim();
  // Reject empty / path-breaking values so a bad param cannot emit
  // `/events//icon/32` or escape the events prefix.
  if (!slug || slug.includes('/') || slug.includes('..')) {
    throw new Error(
      `buildEventSegmentIcons: invalid eventSlug ${JSON.stringify(eventSlug)}`
    );
  }
  const base = `/events/${encodeURIComponent(slug)}`;
  return {
    icon: EVENT_ICON_SIZES.map((edge) => ({
      url: `${base}/icon/${edge}`,
      sizes: `${edge}x${edge}`,
      type: 'image/png',
    })),
    apple: [
      {
        url: `${base}/apple-icon`,
        sizes: `${FAVICON_SIZE_APPLE}x${FAVICON_SIZE_APPLE}`,
        type: 'image/png',
      },
    ],
    shortcut: [
      {
        url: `${base}/icon/${FAVICON_SIZE_32}`,
        sizes: `${FAVICON_SIZE_32}x${FAVICON_SIZE_32}`,
        type: 'image/png',
      },
    ],
  };
}

const DEFAULT_BG = '#18181b';
const DEFAULT_FG = '#ffffff';

/**
 * First letter for the letter-mark fallback. Empty / whitespace → "C"
 * (ConferenceOS default).
 */
export function eventFaviconLetter(name: string | null | undefined): string {
  const trimmed = name?.trim();
  if (!trimmed) return 'C';
  const ch = trimmed.charAt(0);
  return ch.toLocaleUpperCase();
}

/**
 * True when a stored logo URL can be used as a favicon image source.
 * Accepts absolute http(s) and site-relative paths (leading `/`, not `//`).
 */
export function isUsableFaviconSourceUrl(
  raw: string | null | undefined
): boolean {
  const trimmed = raw?.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) {
    // Protocol-relative is not a local asset path.
    return !trimmed.startsWith('//');
  }
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Resolve a logo/favicon asset to an absolute URL for ImageResponse / <img>.
 * Returns null when the value is empty or not a usable source.
 */
export function absoluteFaviconSourceUrl(
  raw: string | null | undefined,
  origin: string
): string | null {
  if (!isUsableFaviconSourceUrl(raw)) return null;
  const trimmed = raw!.trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  const base = origin.replace(/\/$/, '');
  if (trimmed.startsWith('/')) {
    return `${base}${trimmed}`;
  }
  return `${base}/${trimmed}`;
}

/**
 * Prefer an explicit favicon URL; otherwise use the logo. Both optional.
 * Pure resolver so tests do not need a database.
 */
export function resolveEventFaviconSource(input: {
  logoUrl?: string | null;
  faviconUrl?: string | null;
}): string | null {
  if (isUsableFaviconSourceUrl(input.faviconUrl)) {
    return input.faviconUrl!.trim();
  }
  if (isUsableFaviconSourceUrl(input.logoUrl)) {
    return input.logoUrl!.trim();
  }
  return null;
}

/** Background for letter-mark / padded logo tile. */
export function eventFaviconBackground(
  themeDarkBg: string | null | undefined
): string {
  const v = themeDarkBg?.trim();
  if (v && /^#[0-9a-fA-F]{6}$/.test(v)) return v;
  return DEFAULT_BG;
}

/** Foreground letter color. */
export function eventFaviconForeground(
  themePrimaryColor: string | null | undefined
): string {
  const v = themePrimaryColor?.trim();
  if (v && /^#[0-9a-fA-F]{6}$/.test(v)) return v;
  return DEFAULT_FG;
}

/**
 * Parse generateImageMetadata `id` (or size export) into a pixel size.
 * Unknown / invalid → 32 (browser tab default).
 */
export function parseEventIconSizeId(
  id: string | number | null | undefined
): EventIconSize {
  const n = typeof id === 'number' ? id : Number.parseInt(String(id ?? ''), 10);
  if (n === FAVICON_SIZE_192 || n === FAVICON_SIZE_512 || n === FAVICON_SIZE_32) {
    return n;
  }
  return FAVICON_SIZE_32;
}

/**
 * Normalize organizer logo / favicon URL input for storage without schema
 * changes: site-relative paths stay relative; absolute URLs go through HTTPS
 * image validation when `normalizeAbsolute` is provided by the caller.
 */
export function normalizeLogoOrPathInput(
  value: string | null | undefined
): { kind: 'empty' } | { kind: 'path'; value: string } | { kind: 'absolute'; value: string } {
  if (value == null) return { kind: 'empty' };
  const trimmed = value.trim();
  if (!trimmed) return { kind: 'empty' };
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return { kind: 'path', value: trimmed };
  }
  return { kind: 'absolute', value: trimmed };
}

/** Letter font size that fits the tile (roughly 62% of edge). */
export function letterFontSizeForIcon(edge: number): number {
  return Math.max(12, Math.round(edge * 0.62));
}

/** Corner radius scales with size so 32px stays slightly rounded. */
export function iconCornerRadius(edge: number): number {
  return Math.max(4, Math.round(edge * 0.18));
}
