/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
  // Show the backend demo banner only when both the session cookie and Event.demoMode enable preview.
  // This indicator never grants authorization.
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
