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
  const brand =
    (await getPublicBrand(eventSlug)) ?? emptyPublicBrand(eventSlug);

  return (
    <PublicLayoutClient initialBrand={brand}>{children}</PublicLayoutClient>
  );
}
