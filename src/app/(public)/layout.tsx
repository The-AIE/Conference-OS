/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import {
  emptyPublicBrand,
  eventSlugFromPathname,
  getPublicBrand,
} from '@/lib/public-brand';
import { loadHomepageCampaignState } from '@/lib/homepage-campaign-server';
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
  // #1231 / #1211: SSR path respects the signed-in viewer's registration so
  // the header ticket CTA hides once they already hold a seat. The JSON brand
  // API does not pass this flag (public cache must stay viewer-agnostic).
  const [resolvedBrand, homepageCampaignState] = await Promise.all([
    getPublicBrand(eventSlug, { respectViewerRegistration: true }),
    isHomepage ? loadHomepageCampaignState() : Promise.resolve(null),
  ]);
  const brand = resolvedBrand ?? emptyPublicBrand(eventSlug);

  return (
    <PublicLayoutClient
      initialBrand={brand}
      initialHomepageCampaignPhase={homepageCampaignState?.phase ?? null}
    >
      {children}
    </PublicLayoutClient>
  );
}
