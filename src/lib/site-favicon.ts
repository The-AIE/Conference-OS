/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { EventIconDescriptor } from '@/lib/event-favicon';
import { isUsableFaviconSourceUrl } from '@/lib/event-favicon';
import { isAllThingsAiParent } from '@/lib/parent-site-appearance';

export type SiteIcons = {
  icon: EventIconDescriptor[];
  apple: EventIconDescriptor[];
  shortcut?: EventIconDescriptor[];
};

export type FaviconBranding = {
  faviconUrl?: string | null;
  parentSiteUrl?: string | null;
};

export const ATAI_FAVICON_PATH = '/brand/atai-favicon-v1';
export const LEGACY_SITE_ICON: EventIconDescriptor = {
  url: '/favicon.ico', sizes: '64x64', type: 'image/x-icon',
};

/** Exact rel/type/sizes counterparts of the five staging favicon files. */
const ATAI_ICONS: SiteIcons = {
  icon: [
    { url: `${ATAI_FAVICON_PATH}/favicon.ico`, sizes: '48x48' },
    { url: `${ATAI_FAVICON_PATH}/favicon.svg`, type: 'image/svg+xml' },
    { url: `${ATAI_FAVICON_PATH}/favicon-32x32.png`, sizes: '32x32', type: 'image/png' },
    { url: `${ATAI_FAVICON_PATH}/favicon-16x16.png`, sizes: '16x16', type: 'image/png' },
  ],
  apple: [{ url: `${ATAI_FAVICON_PATH}/apple-touch-icon.png`, sizes: '180x180' }],
};

const BUILTIN_ATAI_PATHS = new Set([
  '/brand/allthingsai-favicon.svg',
  ...ATAI_ICONS.icon.map((icon) => icon.url),
  ...ATAI_ICONS.apple.map((icon) => icon.url),
]);

function usesBuiltinAtaiFavicon(branding: FaviconBranding): boolean {
  if (!isAllThingsAiParent(branding.parentSiteUrl) || !branding.faviconUrl) return false;
  try {
    const url = new URL(branding.faviconUrl.trim(), 'https://events.allthingsai.org');
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    const officialHost = url.hostname === 'events.allthingsai.org' || isAllThingsAiParent(url.origin);
    return officialHost && BUILTIN_ATAI_PATHS.has(url.pathname);
  } catch {
    return false;
  }
}

export type SiteIconSelection =
  | { kind: 'atai-bundle'; icons: SiteIcons }
  | { kind: 'custom'; icons: SiteIcons }
  | { kind: 'none' };

/** Custom uploads remain custom; only the existing official ATA mark uses the kit. */
export function resolveOrganizationIcons(branding: FaviconBranding): SiteIconSelection {
  if (!isUsableFaviconSourceUrl(branding.faviconUrl)) return { kind: 'none' };
  if (usesBuiltinAtaiFavicon(branding)) return { kind: 'atai-bundle', icons: ATAI_ICONS };
  const url = branding.faviconUrl!.trim();
  return { kind: 'custom', icons: { icon: [{ url }], apple: [{ url }], shortcut: [{ url }] } };
}

/** Restore Next's former automatic ICO candidate for every non-bundle path. */
export function withLegacySiteIcon(icons: SiteIcons): SiteIcons {
  return { ...icons, icon: [LEGACY_SITE_ICON, ...icons.icon] };
}
