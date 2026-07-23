/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { prisma } from '@/lib/db';
import { searchPublicContent } from '@/lib/search';
import { SearchForm } from '@/components/search-form';
import { SearchResults } from '@/components/search-results';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Search — ConferenceOS',
  description: 'Search published events, sessions, speakers, sponsors, and more.',
  robots: { index: false, follow: true },
};

interface PageProps {
  searchParams: Promise<{ q?: string | string[] }>;
}

function firstParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

export default async function PublicSearchPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const q = firstParam(params.q);

  const results = await searchPublicContent(prisma, q);

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      <div className="mb-8">
        <SearchForm
          action="/search"
          defaultQuery={q}
          placeholder="Search events, sessions, speakers…"
          variant="public"
          enableShortcut
        />
      </div>

      <main id="search-results" aria-label="Search results">
        <SearchResults
          results={results}
          variant="public"
          emptyHint="Only published public content is searchable. Draft sessions and private data never appear here."
        />
      </main>

      <p className="mt-10 text-sm text-gray-500">
        <Link href="/events" className="text-blue-600 hover:underline">
          Browse all events
        </Link>
        {' · '}
        <Link href="/speakers" className="text-blue-600 hover:underline">
          Speaker directory
        </Link>
      </p>
    </div>
  );
}
