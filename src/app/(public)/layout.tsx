/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { eventTicketPath, eventCapabilityRoute, isEventAccessPath } from '@/lib/event-access';
import type { ReactNode } from 'react';
import { eventAccessCookieName } from '@/lib/event-access';
import { resolvePublicEventAccess } from '@/lib/public-event-access';
import { cookies, headers } from 'next/headers';
import {
  emptyPublicBrand,
  eventSlugFromPathname,
  getPublicBrand,
  getPublicFamilyNav,
} from '@/lib/public-brand';
import { loadHomepageCampaignState } from '@/lib/homepage-campaign-server';
import { MarketingConsentBanner } from '@/components/analytics/marketing-consent-banner';
import { SiteAnalytics } from '@/components/analytics/site-analytics';
import { getPublicSiteAnnouncement } from '@/lib/site-announcement-public';
import { getSiteFooterOverride } from '@/lib/nav-items-query';
import { getCachedOrgRootBranding } from '@/lib/organization-root-branding';
import { resolveSiteFooterLegalLinks } from '@/lib/site-footer-legal';
import { loadSiteChrome } from '@/lib/site-chrome-load';
import PublicLayoutClient from './public-layout-client';

/**
 * Resolve event or organization branding on the server using the middleware pathname so the first
 * HTML already shows the correct logo. Seed public-layout-client.tsx with that brand while it
 * handles interactive navigation.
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
  let eventSlug = eventSlugFromPathname(pathname);
  if (eventCapabilityRoute(pathname) || (eventSlug && (isEventAccessPath(pathname, eventSlug) || eventTicketPath(pathname, eventSlug)))) return <>{children}</>;
  if (eventSlug) {
    const store = await cookies();
    const access = await resolvePublicEventAccess(eventSlug, store.get(eventAccessCookieName(eventSlug))?.value);
    if (!access.ok) eventSlug = '';
  }
  const isHomepage = pathname === '/';
  const installChrome = loadSiteChrome();
  // Hide the SSR ticket CTA when the viewer already holds a seat. Keep the public JSON brand API
  // viewer-agnostic so its cache cannot leak personalized state.
  const siteFooterLegalPromise = resolveSiteFooterLegalLinks(installChrome.footer.variant);
  const [resolvedBrand, homepageCampaignState, announcement, siteFooterColumns, siteFooterLegal, orgBranding] =
    await Promise.all([
      // Request the parent and events navigation bars only for the SSR shell.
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
  // Seed family navigation even for an unknown event slug so the tenant's parent-site header remains
  // available through later navigation.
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
      siteChrome={installChrome}
    >
      <SiteAnalytics position="before" />
      {children}
      <SiteAnalytics position="after" />
      <MarketingConsentBanner />
    </PublicLayoutClient>
  );
}
