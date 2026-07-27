/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { MapPin, ExternalLink } from 'lucide-react';
import { prisma } from '@/lib/db';
import { eventPageTitle } from '@/lib/page-title';
import { tzDateTimeWithZone } from '@/lib/format-time';
import { listPublishedOffsiteEvents } from '@/lib/offsite-events';
import {
  buildAppleMapsUrl,
  mapsQueryFromLocation,
  resolveOpenInMapsUrl,
} from '@/lib/offsite-events-core';
import { resolvePublicSponsorLogoUrl } from '@/lib/sponsor-logo';
/* eslint-disable @next/next/no-img-element */

interface OffsiteListPageProps {
  params: Promise<{ eventSlug: string }>;
}

export async function generateMetadata({ params }: OffsiteListPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event
      ? eventPageTitle('Offsite events', event.name)
      : 'Offsite events',
    description: event
      ? `Side events, dinners, and mixers for ${event.name}`
      : 'Offsite and side events',
  };
}

export default async function OffsiteListPage({ params }: OffsiteListPageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      timezone: true,
    },
  });

  if (!event) {
    notFound();
  }

  const offsites = await listPublishedOffsiteEvents(event.id);
  const timezone = event.timezone || 'America/New_York';

  return (
    <div className="bg-white py-12 sm:py-16">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        <nav aria-label="Breadcrumb" className="mb-6 text-sm text-gray-500">
          <ol className="flex flex-wrap items-center gap-1.5">
            <li>
              <Link
                href={`/events/${event.slug}`}
                className="font-medium text-nebula-600 hover:text-nebula-700"
              >
                {event.name}
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li className="text-gray-700" aria-current="page">
              Offsite events
            </li>
          </ol>
        </nav>

        <h1 className="text-3xl font-bold text-gray-900">Offsite &amp; side events</h1>
        <p className="mt-2 text-gray-600">
          Dinners, mixers, and gatherings away from the main venue for{' '}
          {event.name}.
        </p>

        {offsites.length === 0 ? (
          <p className="mt-10 text-gray-500">
            No offsite events have been published yet. Check back closer to the
            conference.
          </p>
        ) : (
          <ul className="mt-10 space-y-6">
            {offsites.map((item) => {
              const mapsHref = resolveOpenInMapsUrl(item);
              const query = mapsQueryFromLocation(item);
              const appleHref = query ? buildAppleMapsUrl(query) : null;
              const hostLogo = item.sponsor
                ? resolvePublicSponsorLogoUrl({
                    logoUrl: item.sponsor.logoUrl,
                    companyName: item.sponsor.companyName,
                  })
                : null;

              return (
                <li
                  key={item.id}
                  className="rounded-xl border border-gray-200 bg-gray-50 p-5 sm:p-6"
                >
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <h2 className="text-xl font-semibold text-gray-900">
                        <Link
                          href={`/events/${event.slug}/offsite/${item.id}`}
                          className="hover:text-nebula-700 hover:underline"
                        >
                          {item.title}
                        </Link>
                      </h2>

                      {item.startTime && (
                        <p className="mt-1 text-sm text-gray-600">
                          {tzDateTimeWithZone(item.startTime, timezone)}
                          {item.endTime
                            ? ` – ${tzDateTimeWithZone(item.endTime, timezone)}`
                            : ''}
                        </p>
                      )}

                      {(item.locationName || item.address) && (
                        <p className="mt-2 flex items-start gap-2 text-sm text-gray-700">
                          <MapPin
                            className="mt-0.5 h-4 w-4 shrink-0 text-nebula-600"
                            aria-hidden
                          />
                          <span>
                            {item.locationName && (
                              <span className="font-medium">
                                {item.locationName}
                              </span>
                            )}
                            {item.locationName && item.address && <br />}
                            {item.address}
                          </span>
                        </p>
                      )}

                      {item.description && (
                        <p className="mt-3 text-sm text-gray-600 line-clamp-3 whitespace-pre-line">
                          {item.description}
                        </p>
                      )}

                      {item.sponsor && (
                        <div className="mt-4 flex items-center gap-3">
                          {hostLogo ? (
                            <img
                              src={hostLogo}
                              alt=""
                              className="h-8 w-auto max-w-[120px] object-contain"
                            />
                          ) : null}
                          <p className="text-sm text-gray-600">
                            Hosted by{' '}
                            <span className="font-medium text-gray-900">
                              {item.sponsor.companyName}
                            </span>
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-col gap-2 sm:items-end">
                      <Link
                        href={`/events/${event.slug}/offsite/${item.id}`}
                        className="inline-flex min-h-11 items-center justify-center rounded-lg bg-nebula-600 px-4 py-2 text-sm font-medium text-white hover:bg-nebula-700"
                      >
                        Details
                      </Link>
                      {mapsHref && (
                        <a
                          href={mapsHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
                        >
                          <ExternalLink className="h-4 w-4" aria-hidden />
                          Open in Maps
                        </a>
                      )}
                      {appleHref && mapsHref !== appleHref && (
                        <a
                          href={appleHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-gray-500 underline-offset-2 hover:underline"
                        >
                          Apple Maps
                        </a>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
