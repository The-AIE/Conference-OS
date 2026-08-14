/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import type { ReactNode } from 'react';
import { SitewideDemoIndicator } from '@/components/demo-discovery';
import { readDemoSessionCookies } from '@/lib/demo-mode-session-server';
import AdminLayoutClient from './admin-layout-client';

export default async function AdminRootLayout({
  children,
}: {
  children: ReactNode;
}) {
  // UI-only: show compact Demo Mode bar on sitewide backend pages
  // (/organizer, /organizer/venues, /organizer/reviews, …) when the visitor
  // previously entered a demo session AND Event.demoMode still enables
  // preview for that session (#1210). Cookie alone is never enough (#387).
  // Never used for auth decisions.
  const demoSession = await readDemoSessionCookies();

  return (
    <>
      <SitewideDemoIndicator
        scope="admin"
        active={demoSession.active}
        eventSlug={demoSession.eventSlug}
      />
      <AdminLayoutClient>{children}</AdminLayoutClient>
    </>
  );
}
