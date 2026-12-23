/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

import type { NavLink } from '@/lib/nav-items';
import { getSiteFooterLegalLinks, getSiteFooterLegalOverride } from '@/lib/nav-items-query';
import type { SiteChromeConfig } from '@/lib/site-chrome-config';

/**
 * Legal links for one public footer, on the site shell and on event pages.
 *
 * Brand: null when no SITE rows are saved, so the brand footer uses
 * `footer.defaultLegal`. Product: the saved list, or the product legal list
 * when nothing is saved. An empty saved list stays empty for both.
 */
export async function resolveSiteFooterLegalLinks(
  variant: SiteChromeConfig['footer']['variant'],
): Promise<NavLink[] | null> {
  if (variant === 'brand') return getSiteFooterLegalOverride();
  return getSiteFooterLegalLinks();
}
