/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import {
  emptyPublicBrand,
  eventSlugFromPathname,
  getPublicBrand,
  getPublicFamilyNav,
} from '@/lib/public-brand';
import { loadHomepageCampaignState } from '@/lib/homepage-campaign-server';
import { SiteAnalytics, SiteConsentBanner, siteHasTrackers } from '@/components/analytics/site-analytics';
import { getPublicSiteAnnouncement } from '@/lib/site-announcement-public';
import { getSiteFooterLegalLinks, getSiteFooterLegalOverride, getSiteFooterOverride } from '@/lib/nav-items-query';
import { getCachedOrgRootBranding } from '@/lib/organization-root-branding';
import { loadSiteChrome } from '@/lib/site-chrome-load';
import PublicLayoutClient from './public-layout-client';

/**
 * Public route-group layout — Server Component.
 *
 * Resolves the header brand on the server from middleware `x-pathname` so
 * the first HTML payload already carries the event/org logo. The previous
 * client-only `useEffect` → `/api/public/brand` path painted the ConferenceOS
 * product mark until the fetch resolved (#1127 logo flash).
 *
 * Interactive chrome (mobile menu, nav active state) lives in
 * `public-layout-client.tsx` and receives the seeded brand as a prop.
 */
export default async function PublicLayout({
  children,
}: {
  children: ReactNode;
}) {
  const h = await headers();
  const pathname =
    h.get('x-pathname')?.trim() ||
    h.get('x-invoke-path')?.trim() ||
    h.get('next-url')?.trim() ||
    '';
  const eventSlug = eventSlugFromPathname(pathname);
  const isHomepage = pathname === '/';
  const installChrome = loadSiteChrome();
  // #1231 / #1211: SSR path respects the signed-in viewer's registration so
  // the header ticket CTA hides once they already hold a seat. The JSON brand
  // API does not pass this flag (public cache must stay viewer-agnostic).
  // A brand footer uses footer.defaultLegal only when legalLinks is null.
  // A product footer keeps the product legal list when no SITE rows are saved.
  const siteFooterLegalPromise =
    installChrome.footer.variant === 'brand' ? getSiteFooterLegalOverride() : getSiteFooterLegalLinks();
  const [resolvedBrand, homepageCampaignState, announcement, siteFooterColumns, siteFooterLegal, orgBranding] =
    await Promise.all([
      // #1983: only the SSR shell asks for the parent bar + events bar.
      getPublicBrand(eventSlug, {
        respectViewerRegistration: true,
        includeFamilyNav: true,
      }),
      isHomepage ? loadHomepageCampaignState() : Promise.resolve(null),
      getPublicSiteAnnouncement(),
      // Organizer-saved SITE footer columns (null = built-in).
      getSiteFooterOverride(),
      siteFooterLegalPromise,
      getCachedOrgRootBranding(),
    ]);
  const brand = resolvedBrand ?? emptyPublicBrand(eventSlug);
  // #1983: an unknown event slug still seeds the family bars, so a tenant with
  // a parent site never drops to the single header for the rest of the visit.
  if (!resolvedBrand && eventSlug) {
    const family = await getPublicFamilyNav({ respectViewerRegistration: true });
    if (family) brand.family = family;
  }

  return (
    <PublicLayoutClient
      initialBrand={brand}
      initialHomepageCampaignPhase={homepageCampaignState?.phase ?? null}
      announcement={announcement}
      siteFooterColumns={siteFooterColumns}
      siteFooterLegal={siteFooterLegal}
      footerBlurb={orgBranding.blurb}
      footerRegionLine={orgBranding.location ?? null}
      marketingTrackersPresent={siteHasTrackers()}
      siteChrome={installChrome}
    >
      <SiteAnalytics position="before" />
      {children}
      <SiteAnalytics position="after" />
      <SiteConsentBanner />
    </PublicLayoutClient>
  );
}
