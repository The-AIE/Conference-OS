/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { SearchForm } from '@/components/search-form';
import { NotFoundReporter } from '@/components/not-found-reporter';
import { EventNotFoundSuggestions } from '@/components/not-found-suggestions';
import {
  CalendarDays,
  Home,
  Map,
  Mic,
  Route,
  Ticket,
  Users,
  HeartHandshake,
  Handshake,
  GraduationCap,
  Building2,
} from 'lucide-react';
import { eventSlugFromPath } from '@/lib/not-found-suggestions';

type SiteLink = {
  label: string;
  sub: string;
  icon: React.ComponentType<{ className?: string }>;
};

// Human sitemap of an event's public sections (routes that exist on disk).
// Sessions folds into Schedule (#719) — no separate top-level section.
const EVENT_SECTIONS: SiteLink[] = [
  { label: 'Event home', sub: '', icon: Home },
  { label: 'Schedule', sub: '/schedule', icon: CalendarDays },
  { label: 'Tracks', sub: '/tracks', icon: Route },
  { label: 'Speakers', sub: '/speakers', icon: Mic },
  { label: 'Sponsors', sub: '/sponsors', icon: Building2 },
  { label: 'Partners', sub: '/partners', icon: Handshake },
  { label: 'Tickets & register', sub: '/register', icon: Ticket },
  { label: 'Call for proposals', sub: '/cfp', icon: Users },
  { label: 'Scholarships', sub: '/scholarships', icon: GraduationCap },
  { label: 'Venue', sub: '/venue', icon: Map },
  { label: 'Volunteer', sub: '/volunteers', icon: HeartHandshake },
];

export default function EventNotFound() {
  const pathname = usePathname() ?? '';
  const slug = eventSlugFromPath(pathname);
  const base = slug ? `/events/${slug}` : '/events';

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-12 sm:py-16">
      <NotFoundReporter eventSlug={slug} />
      <Card className="w-full">
        <CardContent className="p-6 sm:p-10">
          <div className="text-center">
            <p className="text-sm font-semibold uppercase tracking-widest text-muted-foreground">
              404
            </p>
            <h1 className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl">
              This page drifted off course
            </h1>
            <p className="mx-auto mt-3 max-w-md text-muted-foreground">
              The page you were looking for isn&apos;t here. Search this event
              or pick a section below to get back on track.
            </p>
          </div>

          <div className="mx-auto mt-6 max-w-md">
            <SearchForm
              action="/search"
              placeholder="Search the site…"
              variant="public"
            />
          </div>

          <EventNotFoundSuggestions />

          <div className="mt-8 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {EVENT_SECTIONS.map(({ label, sub, icon: Icon }) => (
              <Link
                key={label}
                href={`${base}${sub}`}
                className="flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm font-medium transition-colors hover:border-primary/50 hover:bg-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden />
                <span>{label}</span>
              </Link>
            ))}
          </div>

          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Button asChild>
              <Link href={base || '/'}>Back to the event</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/events">All events</Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
