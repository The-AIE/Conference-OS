/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { MapPin, ExternalLink, Users } from 'lucide-react';
import { prisma } from '@/lib/db';
import { eventPageTitle } from '@/lib/page-title';
import { tzDateTimeWithZone } from '@/lib/format-time';
import { getOffsiteEventForEvent } from '@/lib/offsite-events';
import {
  buildAppleMapsUrl,
  buildGoogleMapsEmbedUrl,
  getGoogleMapsApiKey,
  mapsQueryFromLocation,
  resolveOpenInMapsUrl,
} from '@/lib/offsite-events-core';
import { resolvePublicSponsorLogoUrl } from '@/lib/sponsor-logo';
/* eslint-disable @next/next/no-img-element */

interface OffsiteDetailPageProps {
  params: Promise<{ eventSlug: string; offsiteId: string }>;
}

export async function generateMetadata({ params }: OffsiteDetailPageProps) {
  const { eventSlug, offsiteId } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true },
  });
  if (!event) return { title: 'Event Not Found' };

  const offsite = await getOffsiteEventForEvent(event.id, offsiteId, {
    publishedOnly: true,
  });
  if (!offsite) return { title: 'Offsite event not found' };

  return {
    title: eventPageTitle(offsite.title, event.name),
    description:
      offsite.description?.slice(0, 160) ||
      `Offsite event for ${event.name}`,
  };
}

export default async function OffsiteDetailPage({
  params,
}: OffsiteDetailPageProps) {
  const { eventSlug, offsiteId } = await params;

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

  const offsite = await getOffsiteEventForEvent(event.id, offsiteId, {
    publishedOnly: true,
  });

  if (!offsite) {
    notFound();
  }

  const timezone = event.timezone || 'America/New_York';
  const mapsHref = resolveOpenInMapsUrl(offsite);
  const query = mapsQueryFromLocation(offsite);
  const appleHref = query ? buildAppleMapsUrl(query) : null;
  // Optional embed — only when GOOGLE_MAPS_API_KEY is set. Keyless open-in-maps
  // is always available when we have an address or mapsUrl.
  const embedSrc =
    query != null
      ? buildGoogleMapsEmbedUrl(query, getGoogleMapsApiKey())
      : null;
  const hostLogo = offsite.sponsor
    ? resolvePublicSponsorLogoUrl({
        logoUrl: offsite.sponsor.logoUrl,
        companyName: offsite.sponsor.companyName,
      })
    : null;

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
            <li>
              <Link
                href={`/events/${event.slug}/offsite`}
                className="font-medium text-nebula-600 hover:text-nebula-700"
              >
                Offsite events
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li className="text-gray-700 truncate max-w-[12rem]" aria-current="page">
              {offsite.title}
            </li>
          </ol>
        </nav>

        <h1 className="text-3xl font-bold text-gray-900">{offsite.title}</h1>

        {offsite.startTime && (
          <p className="mt-2 text-lg text-gray-600">
            {tzDateTimeWithZone(offsite.startTime, timezone)}
            {offsite.endTime
              ? ` – ${tzDateTimeWithZone(offsite.endTime, timezone)}`
              : ''}
          </p>
        )}

        {offsite.sponsor && (
          <div className="mt-6 flex items-center gap-4 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3">
            {hostLogo ? (
              <img
                src={hostLogo}
                alt=""
                className="h-10 w-auto max-w-[140px] object-contain"
              />
            ) : null}
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
                Hosted by
              </p>
              <p className="text-base font-semibold text-gray-900">
                {offsite.sponsor.website ? (
                  <a
                    href={offsite.sponsor.website}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-nebula-700 hover:underline"
                  >
                    {offsite.sponsor.companyName}
                  </a>
                ) : (
                  offsite.sponsor.companyName
                )}
              </p>
            </div>
          </div>
        )}

        {(offsite.locationName || offsite.address) && (
          <section
            className="mt-8 rounded-xl border border-gray-200 bg-gray-50 p-5 sm:p-6"
            aria-labelledby="location-heading"
          >
            <div className="flex items-start gap-3">
              <MapPin
                className="mt-1 h-6 w-6 shrink-0 text-nebula-600"
                aria-hidden
              />
              <div className="min-w-0 flex-1">
                <h2
                  id="location-heading"
                  className="text-lg font-semibold text-gray-900"
                >
                  {offsite.locationName || 'Location'}
                </h2>
                {offsite.address && (
                  <p className="mt-1 text-gray-700 whitespace-pre-line">
                    {offsite.address}
                  </p>
                )}

                <div className="mt-4 flex flex-wrap gap-3">
                  {mapsHref && (
                    <a
                      href={mapsHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-nebula-600 px-4 py-2 text-sm font-medium text-white hover:bg-nebula-700"
                    >
                      <ExternalLink className="h-4 w-4" aria-hidden />
                      Open in Maps
                    </a>
                  )}
                  {appleHref && (
                    <a
                      href={appleHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
                    >
                      Apple Maps
                    </a>
                  )}
                </div>
                <p className="mt-2 text-xs text-gray-500">
                  Opens Google or Apple Maps — no account or API key required.
                </p>
              </div>
            </div>

            {embedSrc && (
              <div className="mt-6 overflow-hidden rounded-lg border border-gray-200">
                <iframe
                  title={`Map of ${offsite.locationName || offsite.title}`}
                  src={embedSrc}
                  className="h-64 w-full border-0 sm:h-80"
                  loading="lazy"
                  referrerPolicy="no-referrer-when-downgrade"
                  allowFullScreen
                />
              </div>
            )}
          </section>
        )}

        {!offsite.locationName && !offsite.address && mapsHref && (
          <div className="mt-6">
            <a
              href={mapsHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-nebula-600 px-4 py-2 text-sm font-medium text-white hover:bg-nebula-700"
            >
              <ExternalLink className="h-4 w-4" aria-hidden />
              Open in Maps
            </a>
          </div>
        )}

        {offsite.capacity != null && (
          <p className="mt-6 flex items-center gap-2 text-sm text-gray-600">
            <Users className="h-4 w-4" aria-hidden />
            Capacity: {offsite.capacity}
          </p>
        )}

        {offsite.description && (
          <section className="mt-8" aria-labelledby="about-heading">
            <h2
              id="about-heading"
              className="text-lg font-semibold text-gray-900"
            >
              About
            </h2>
            <p className="mt-2 text-gray-700 whitespace-pre-line leading-relaxed">
              {offsite.description}
            </p>
          </section>
        )}

        <p className="mt-10">
          <Link
            href={`/events/${event.slug}/offsite`}
            className="text-sm font-medium text-nebula-600 hover:text-nebula-700"
          >
            ← All offsite events
          </Link>
        </p>
      </div>
    </div>
  );
}
