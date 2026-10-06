/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from 'next/link';
import { EventsDirectory } from '@/components/events-directory';
import { JsonLdScript } from '@/components/json-ld-script';
import { getOrganization } from '@/lib/organization';
import { buildOrganizationJsonLd, buildWebSiteJsonLd } from '@/lib/json-ld';
import { resolvePublicAppOrigin } from '@/lib/public-app-url';

/** Organization-level directory, independent of the featured event's campaign. */
export async function EventDirectoryPage({ mode }: { mode: 'upcoming' | 'past' }) {
  const org = await getOrganization();
  const origin = resolvePublicAppOrigin();
  return (
    <div className="min-h-screen bg-space-900 text-white">
      {mode === 'upcoming' && <>
        <JsonLdScript data={org ? buildOrganizationJsonLd({ name: org.name, logoUrl: org.logoUrl, blurb: org.blurb }, origin) : null} />
        <JsonLdScript data={org ? buildWebSiteJsonLd({ name: org.name }, origin) : null} />
      </>}
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8" id="events">
        {org?.name && <p className="mb-3 text-sm font-medium text-nebula-300">{org.name}</p>}
        <div className="mb-8 flex flex-wrap items-end justify-between gap-5">
          <div>
            <h1 className="text-3xl font-bold sm:text-4xl">{mode === 'upcoming' ? 'Upcoming events' : 'Past events'}</h1>
            <p className="mt-3 text-gray-300">{mode === 'upcoming' ? 'Find your next event.' : 'Explore previous events and available recordings.'}</p>
          </div>
          <nav aria-label="Event listings" className="flex flex-wrap gap-4 text-sm font-medium">
            <Link href="/upcoming-events" aria-current={mode === 'upcoming' ? 'page' : undefined} className="inline-flex min-h-11 items-center text-nebula-300 underline underline-offset-4">Upcoming events</Link>
            <Link href="/past-events" id={mode === 'upcoming' ? 'past' : undefined} aria-current={mode === 'past' ? 'page' : undefined} className="inline-flex min-h-11 items-center text-nebula-300 underline underline-offset-4">Past events</Link>
          </nav>
        </div>
        <EventsDirectory mode={mode} />
      </div>
    </div>
  );
}
