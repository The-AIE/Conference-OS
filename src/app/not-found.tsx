/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { SearchForm } from '@/components/search-form';
import { NotFoundReporter } from '@/components/not-found-reporter';
import { RootNotFoundSuggestions } from '@/components/not-found-suggestions';
import { prisma } from '@/lib/db';
import { isPubliclyListedEvent } from '@/lib/search/scope';

export default async function NotFound() {
  let liveEvents: Array<{ slug: string; name: string }> = [];
  try {
    const rows = await prisma.event.findMany({
      where: {
        status: { in: ['PUBLISHED', 'COMPLETED'] },
      },
      orderBy: { startDate: 'desc' },
      take: 12,
      select: {
        slug: true,
        name: true,
        status: true,
        visibility: true,
        startDate: true,
      },
    });
    liveEvents = rows
      .filter((e) => isPubliclyListedEvent(e))
      .slice(0, 6)
      .map((e) => ({ slug: e.slug, name: e.name }));
  } catch {
    liveEvents = [];
  }

  const featured =
    liveEvents[0] ??
    null;

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-12">
      <NotFoundReporter />
      <Card className="w-full max-w-lg">
        <CardContent className="p-6 text-center sm:p-12">
          <div className="mb-4 sm:mb-6">
            <svg
              className="mx-auto h-16 w-16 text-muted-foreground/50 sm:h-24 sm:w-24"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1}
              aria-hidden
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9.75 9.75l4.5 4.5m0-4.5l-4.5 4.5M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
          </div>
          <h1 className="mb-2 text-3xl font-bold tracking-tight sm:text-4xl">
            404
          </h1>
          <h2 className="mb-4 text-lg font-semibold text-muted-foreground sm:text-xl">
            Page not found
          </h2>
          <p className="mx-auto mb-6 max-w-sm text-muted-foreground">
            The page you are looking for does not exist or may have been moved.
            Search the site or jump to a live event.
          </p>

          <div className="mx-auto mb-6 max-w-md text-left">
            <SearchForm
              action="/search"
              placeholder="Search events, sessions, speakers…"
              variant="public"
            />
          </div>

          <RootNotFoundSuggestions liveEvents={liveEvents} />

          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Button asChild>
              <Link href="/">Go Home</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/events">Browse Events</Link>
            </Button>
            {featured ? (
              <Button variant="outline" asChild>
                <Link href={`/events/${featured.slug}`}>
                  {featured.name}
                </Link>
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
