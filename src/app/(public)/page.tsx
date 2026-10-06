/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { DemoDiscovery } from '@/components/demo-discovery';
import { EventDirectoryPage } from '@/components/event-directory-page';
import { isDemoFlagActive } from '@/lib/demo-mode';
import { getDemoEnabledEvents } from '@/lib/demo-mode-server';

export const revalidate = 60;

/** Every deployment opens on its upcoming events; marketing stays on event routes. */
export default async function Home({ searchParams }: {
  searchParams?: Promise<{ demo?: string | string[] }>;
}) {
  const demoActive = isDemoFlagActive((await searchParams) ?? null);
  const demoEvents = demoActive ? await getDemoEnabledEvents() : [];
  return (
    <>
      {demoActive && <DemoDiscovery events={demoEvents.map((event) => ({
        id: event.id, slug: event.slug, name: event.name, description: event.description,
        startDate: event.startDate.toISOString(), endDate: event.endDate.toISOString(),
      }))} />}
      <EventDirectoryPage mode="upcoming" />
    </>
  );
}
