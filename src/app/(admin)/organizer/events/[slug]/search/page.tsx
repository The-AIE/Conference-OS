/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { searchOrganizerContent } from '@/lib/search';
import { SearchForm } from '@/components/search-form';
import { SearchResults } from '@/components/search-results';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Search — Organizer',
  robots: { index: false, follow: false },
};

interface PageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ q?: string | string[] }>;
}

function firstParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

/**
 * Event-scoped organizer search. requireAdmin (not demo) so registration
 * PII and CFP data never surface to unauthenticated demo visitors.
 */
export default async function OrganizerEventSearchPage({
  params,
  searchParams,
}: PageProps) {
  await requireAdmin();

  const { slug } = await params;
  const q = firstParam((await searchParams).q);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) notFound();

  const results = await searchOrganizerContent(
    prisma,
    q,
    event.id,
    event.slug
  );

  const action = `/organizer/events/${event.slug}/search`;

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <div className="mb-6">
        <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
          {event.name}
        </p>
        <div className="mt-3">
          <SearchForm
            action={action}
            defaultQuery={q}
            placeholder="Sessions, registrations, sponsors, CFP…"
            variant="organizer"
            enableShortcut
          />
        </div>
      </div>

      <main id="search-results" aria-label="Organizer search results">
        <SearchResults
          results={results}
          variant="organizer"
          emptyHint="Results are limited to this event. Cross-event data is never included."
        />
      </main>
    </div>
  );
}
