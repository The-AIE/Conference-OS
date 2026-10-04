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
import { SpaceHeroBg } from '@/components/space-hero-bg';
import { AlienAbduction } from '@/components/alien-abduction';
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
    <div className="min-h-screen bg-background">
      <NotFoundReporter />

      <div className="relative overflow-hidden bg-[#0B1426] px-4 py-14 sm:py-20">
        <SpaceHeroBg seed={4040} starCount={90} imageOpacity={0.9} />
        <div className="relative z-10 mx-auto flex max-w-lg flex-col items-center text-center">
          <AlienAbduction className="mb-2" />
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
            Looks Like the Aliens Took That Page
          </h1>
          <p className="mx-auto mt-3 max-w-sm text-[#C8DFFF]">
            They beamed it up before we could stop them. Search below or jump
            to a live event.
          </p>
        </div>
      </div>

      <div className="flex justify-center px-4 py-10 sm:py-12">
        <Card className="w-full max-w-lg">
          <CardContent className="p-6 text-center sm:p-8">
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
    </div>
  );
}
