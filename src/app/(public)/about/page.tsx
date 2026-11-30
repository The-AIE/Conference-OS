/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * Public About page.
 *
 * This page used to be hardcoded copy about ConferenceOS the product —
 * "ConferenceOS gives organizers one place to publish event information" —
 * on a site that is supposed to be the organizer's, not ours. A visitor to
 * AI Space Jam clicking About got a pitch for the software running it.
 *
 * Everything identity-shaped now comes from the `Organization` singleton and
 * the featured event, which means it is already editable at
 * /organizer/organization with no new schema and no new admin surface.
 *
 * Absence stays a first-class state: with no Organization row (fresh install)
 * the page falls back to describing the platform, because that is genuinely
 * what the site is until someone configures it.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { format } from 'date-fns';
import { prisma } from '@/lib/db';
import { isPubliclyListedVisibility } from '@/lib/event-access';

export const revalidate = 60;

/** Organization + featured event, degrading to null on any database error. */
async function loadAboutData() {
  try {
    return await prisma.organization.findFirst({
      select: {
        name: true,
        tagline: true,
        blurb: true,
        location: true,
        contactEmail: true,
        featuredEvent: {
          select: {
            visibility: true,
            name: true,
            slug: true,
            startDate: true,
            endDate: true,
            description: true,
            venue: { select: { name: true, city: true } },
          },
        },
      },
    });
  } catch {
    // A missing table must degrade, not 500 — same contract as the homepage.
    return null;
  }
}

export async function generateMetadata(): Promise<Metadata> {
  const org = await loadAboutData();
  if (!org) {
    return {
      title: 'About',
      description:
        'Learn how ConferenceOS helps organizers publish events and helps attendees find what matters.',
    };
  }
  return {
    title: `About ${org.name}`,
    description:
      org.blurb ??
      org.tagline ??
      `Learn about ${org.name} — who it is for and what happens there.`,
  };
}

export default async function AboutPage() {
  const org = await loadAboutData();
  const event = isPubliclyListedVisibility(org?.featuredEvent?.visibility)
    ? org?.featuredEvent ?? null : null;

  const eyebrow = org ? `About ${org.name}` : 'About ConferenceOS';
  const heading = org?.tagline ?? 'Events organized with clarity';

  return (
    <section
      aria-labelledby="about-heading"
      className="min-h-screen bg-[#0B1426] px-4 py-20 text-white outline-none sm:px-6 sm:py-24"
    >
      <div className="mx-auto max-w-3xl">
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-[#66AAFF]">
          {eyebrow}
        </p>
        <h1
          id="about-heading"
          className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl"
        >
          {heading}
        </h1>

        {org ? (
          <>
            {org.blurb && (
              <p className="mt-6 text-lg leading-8 text-white/75">{org.blurb}</p>
            )}

            {event && (
              <p className="mt-5 text-lg leading-8 text-white/75">
                The next gathering is{' '}
                <Link
                  href={`/events/${event.slug}`}
                  className="font-semibold text-[#66AAFF] underline underline-offset-4 hover:no-underline"
                >
                  {event.name}
                </Link>
                , {format(new Date(event.startDate), 'MMMM d')}–
                {format(new Date(event.endDate), 'd, yyyy')}
                {event.venue ? ` at ${event.venue.name}, ${event.venue.city}` : ''}.
                {event.description ? ` ${event.description}` : ''}
              </p>
            )}

            {org.location && (
              <p className="mt-5 text-sm uppercase tracking-[0.14em] text-white/45">
                {org.location}
              </p>
            )}
          </>
        ) : (
          /* No Organization row yet — describe the platform rather than
             inventing an identity for an unconfigured install. */
          <>
            <p className="mt-6 text-lg leading-8 text-white/75">
              ConferenceOS gives organizers one place to publish event
              information, coordinate programs, and guide attendees from
              discovery through the event day.
            </p>
            <p className="mt-5 text-lg leading-8 text-white/75">
              Public pages are designed to make schedules, speakers,
              registration, and event updates easy to find without exposing
              private organizer tools or attendee information.
            </p>
          </>
        )}

        <div className="mt-10 flex flex-wrap gap-4">
          {/* Link directly to the events directory at `/`; /events redirects there with status 308. */}
          <Link
            href="/"
            className="inline-flex min-h-11 items-center rounded-full bg-[#66AAFF] px-6 py-3 font-semibold text-[#07101f] transition hover:bg-[#8bc0ff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#66AAFF]"
          >
            Browse events
          </Link>
          <Link
            href="/news"
            className="inline-flex min-h-11 items-center rounded-full border border-white/25 px-6 py-3 font-semibold text-white transition hover:border-white/50 hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
          >
            Read the news
          </Link>
          {org?.contactEmail && (
            <a
              href={`mailto:${org.contactEmail}`}
              className="inline-flex min-h-11 items-center rounded-full border border-white/25 px-6 py-3 font-semibold text-white transition hover:border-white/50 hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
            >
              Contact us
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
