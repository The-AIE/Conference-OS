/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { EventIconDescriptor } from '@/lib/event-favicon';
import { isUsableFaviconSourceUrl } from '@/lib/event-favicon';

export type SiteIcons = {
  icon: EventIconDescriptor[];
  apple: EventIconDescriptor[];
  shortcut?: EventIconDescriptor[];
};

export type FaviconBranding = {
  faviconUrl?: string | null;
  /**
   * Accepted and ignored. Which icon a tenant gets is `faviconUrl` alone;
   * the parent site URL does not select a kit.
   */
  parentSiteUrl?: string | null;
};

export const LEGACY_SITE_ICON: EventIconDescriptor = {
  url: '/favicon.ico', sizes: '64x64', type: 'image/x-icon',
};

export type SiteIconSelection =
  | { kind: 'custom'; icons: SiteIcons }
  | { kind: 'none' };

/**
 * A usable favicon URL is that icon. Anything missing or rejected is `none`,
 * which is not a custom icon and not a bundled kit.
 */
export function resolveOrganizationIcons(branding: FaviconBranding): SiteIconSelection {
  if (!isUsableFaviconSourceUrl(branding.faviconUrl)) return { kind: 'none' };
  const url = branding.faviconUrl!.trim();
  return { kind: 'custom', icons: { icon: [{ url }], apple: [{ url }], shortcut: [{ url }] } };
}

/** Restore Next's former automatic ICO candidate beside the caller's icons. */
export function withLegacySiteIcon(icons: SiteIcons): SiteIcons {
  return { ...icons, icon: [LEGACY_SITE_ICON, ...icons.icon] };
}
