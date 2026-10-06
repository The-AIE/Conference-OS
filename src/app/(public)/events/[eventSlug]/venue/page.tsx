/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import Image from 'next/image';
import Link from 'next/link';
import { MapPin } from 'lucide-react';
import {
  ATAI_2027_RALEIGH_GALLERY,
  ATAI_2027_ROOM_TO_GROW,
  getAtai2027VenueHero,
  isAllThingsAi2027Event,
} from '@/lib/atai-2027-public-content';

interface VenuePageProps {
  params: Promise<{
    eventSlug: string;
  }>;
}

export async function generateMetadata({ params }: VenuePageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, venue: { select: { name: true } } },
  });

  if (!event) {
    return { title: 'Event Not Found' };
  }

  return {
    title: event.venue
      ? `Venue - ${event.venue.name} | ${event.name}`
      : `Venue | ${event.name}`,
    description: event.venue
      ? `${event.venue.name} venue details and floor maps for ${event.name}`
      : `Venue information for ${event.name}`,
  };
}

function floorPlanLabel(url: string): string {
  return (
    url
      .split('/')
      .pop()
      ?.replace(/\.[a-z0-9]+$/i, '')
      .replace(/-/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase()) ?? 'Floor plan'
  );
}

export default async function VenuePage({ params }: VenuePageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      venue: true,
    },
  });

  if (!event) {
    notFound();
  }

  const venue = event.venue;
  const hero = getAtai2027VenueHero({ eventSlug, venue });
  const showAtaiGallery = isAllThingsAi2027Event(eventSlug);

  return (
    <div className="bg-white py-16">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <nav aria-label="Breadcrumb" className="mb-6 text-sm text-gray-500">
          <ol className="flex flex-wrap items-center gap-1.5">
            <li>
              <Link
                href={`/events/${eventSlug}`}
                className="font-medium text-nebula-600 hover:text-nebula-700"
              >
                {event.name}
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li className="text-gray-700" aria-current="page">
              Venue
            </li>
          </ol>
        </nav>

        <h1 className="text-3xl font-bold text-gray-900 mb-2">Venue</h1>
        <p className="text-gray-600 mb-10">{event.name}</p>

        {hero && (
          <figure className="mb-12 overflow-hidden rounded-2xl bg-gray-950">
            <Image
              src={hero.src}
              alt={hero.alt}
              width={hero.width}
              height={hero.height}
              priority
              className="max-h-[34rem] w-full object-cover"
              sizes="100vw"
            />
            <figcaption className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm text-white/80 sm:px-6">
              <span>{hero.caption}</span>
              <span>{hero.credit}</span>
            </figcaption>
          </figure>
        )}

        {showAtaiGallery && (
          <section
            className="mb-12 grid gap-8 overflow-hidden rounded-2xl bg-[#0B1426] text-white md:grid-cols-[1.1fr_0.9fr]"
            aria-labelledby="room-to-grow-heading"
          >
            <div className="p-6 sm:p-8 lg:p-10">
              <p className="text-sm font-semibold uppercase tracking-[0.18em] text-[#8bc0ff]">
                Raleigh is growing with us
              </p>
              <h2
                id="room-to-grow-heading"
                className="mt-3 text-2xl font-bold sm:text-3xl"
              >
                Room to grow
              </h2>
              <p className="mt-4 max-w-xl leading-7 text-white/75">
                The convention-center expansion begins with the relocated Red
                Hat Amphitheater, bringing another place to gather to downtown.
                We’re excited to grow alongside a city making room for more
                ideas, events, and community.
              </p>
              <a
                href={ATAI_2027_ROOM_TO_GROW.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-5 inline-flex min-h-11 items-center font-medium text-[#8bc0ff] underline underline-offset-4 hover:text-white"
              >
                See the amphitheater project
              </a>
            </div>
            <figure className="flex flex-col bg-black/20">
              <Image
                src={ATAI_2027_ROOM_TO_GROW.src}
                alt={ATAI_2027_ROOM_TO_GROW.alt}
                width={ATAI_2027_ROOM_TO_GROW.width}
                height={ATAI_2027_ROOM_TO_GROW.height}
                className="h-full min-h-64 w-full object-cover"
                sizes="(max-width: 768px) 100vw, 45vw"
              />
              <figcaption className="flex flex-wrap justify-between gap-x-3 gap-y-1 px-4 py-3 text-sm text-white/75">
                <span>{ATAI_2027_ROOM_TO_GROW.caption}</span>
                <span>{ATAI_2027_ROOM_TO_GROW.credit}</span>
              </figcaption>
            </figure>
          </section>
        )}

        {!venue ? (
          <p className="text-gray-500">
            Venue details have not been published for this event yet.
          </p>
        ) : (
          <>
            <section
              className="mb-12 rounded-xl border border-gray-200 bg-gray-50 p-6 sm:p-8"
              aria-labelledby="venue-details-heading"
            >
              <div className="flex items-start gap-3">
                <MapPin
                  className="mt-1 h-6 w-6 shrink-0 text-nebula-600"
                  aria-hidden="true"
                />
                <div>
                  <h2
                    id="venue-details-heading"
                    className="text-2xl font-semibold text-gray-900"
                  >
                    {venue.name}
                  </h2>
                  <p className="mt-2 text-gray-700">
                    {venue.address}
                    <br />
                    {venue.city}, {venue.state}
                    {venue.zip ? ` ${venue.zip}` : ''}
                    {venue.country && venue.country !== 'US'
                      ? `, ${venue.country}`
                      : ''}
                  </p>
                  {venue.mapUrl && (
                    <a
                      href={venue.mapUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-3 inline-flex min-h-11 items-center text-sm font-medium text-nebula-600 hover:text-nebula-700"
                    >
                      Open in maps →
                    </a>
                  )}
                  {venue.website && (
                    <a
                      href={venue.website}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-3 ml-4 inline-flex min-h-11 items-center text-sm font-medium text-nebula-600 hover:text-nebula-700"
                    >
                      Venue website →
                    </a>
                  )}
                </div>
              </div>
              {(venue.parkingInfo || venue.accessibilityInfo) && (
                <div className="mt-6 grid gap-4 border-t border-gray-200 pt-6 sm:grid-cols-2">
                  {venue.parkingInfo && (
                    <div>
                      <h3 className="text-sm font-semibold text-gray-900">
                        Parking
                      </h3>
                      <p className="mt-1 text-sm text-gray-600">
                        {venue.parkingInfo}
                      </p>
                    </div>
                  )}
                  {venue.accessibilityInfo && (
                    <div>
                      <h3 className="text-sm font-semibold text-gray-900">
                        Accessibility
                      </h3>
                      <p className="mt-1 text-sm text-gray-600">
                        {venue.accessibilityInfo}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </section>

            {venue.floorPlanUrls.length > 0 && (
              <section aria-labelledby="venue-maps-heading">
                <h2
                  id="venue-maps-heading"
                  className="text-2xl font-bold text-gray-900 mb-2"
                >
                  Floor maps
                </h2>
                <p className="text-gray-600 mb-8">
                  {venue.name} — {venue.address}, {venue.city}, {venue.state}
                </p>
                <div className="grid grid-cols-1 gap-8 md:grid-cols-2">
                  {venue.floorPlanUrls.map((url) => {
                    const label = floorPlanLabel(url);
                    return (
                      <a
                        key={url}
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block overflow-hidden rounded-lg border border-gray-200 transition-shadow hover:shadow-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
                      >
                        {/* Floor-plan URLs are organizer-uploaded; host allowlist varies. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={url}
                          alt={`${label} floor plan`}
                          className="h-auto w-full"
                        />
                        <p className="border-t border-gray-100 px-4 py-3 text-sm font-medium text-gray-700">
                          {label}
                        </p>
                      </a>
                    );
                  })}
                </div>
              </section>
            )}

            {venue.floorPlanUrls.length === 0 && (
              <p className="text-gray-500">
                Floor maps will be published closer to the event.
              </p>
            )}

            {showAtaiGallery && (
              <section className="mt-14" aria-labelledby="raleigh-gallery-heading">
                <h2
                  id="raleigh-gallery-heading"
                  className="mb-2 text-2xl font-bold text-gray-900"
                >
                  Explore downtown Raleigh
                </h2>
                <p className="mb-7 max-w-3xl text-gray-600">
                  The conference continues beyond the convention center. Find
                  a welcoming downtown, a lively local community, and plenty to
                  discover nearby.
                </p>
                <div className="grid gap-5 sm:grid-cols-2">
                  {ATAI_2027_RALEIGH_GALLERY.map((photo) => (
                    <figure
                      key={photo.src}
                      className="overflow-hidden rounded-xl border border-gray-200 bg-white"
                    >
                      <Image
                        src={photo.src}
                        alt={photo.alt}
                        width={photo.width}
                        height={photo.height}
                        className="aspect-[3/2] w-full object-cover"
                        sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 600px"
                      />
                      <figcaption className="flex flex-wrap justify-between gap-x-3 gap-y-1 px-4 py-3 text-sm text-gray-600">
                        <span>{photo.caption}</span>
                        {'credit' in photo && <span>{photo.credit}</span>}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        <div className="mt-12">
          <Link
            href={`/events/${eventSlug}`}
            className="inline-flex min-h-11 items-center text-sm font-medium text-nebula-600 hover:text-nebula-700"
          >
            ← Back to event
          </Link>
        </div>
      </div>
    </div>
  );
}
