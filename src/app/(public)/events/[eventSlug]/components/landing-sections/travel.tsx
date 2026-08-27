/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #9: public "Hotel & Travel" section — hotel blocks (rate/deadline/booking
 * link), airport/transit info, and parking. Minimal by design (BACKLOG
 * R-14): a links-and-dates page, not full housing management.
 *
 * Parking is intentionally rendered from `venueParkingInfo`
 * (Venue.parkingInfo, already shown on the /venue page) rather than a
 * second organizer-entered field — one source of truth, linked from here.
 */
import Link from 'next/link';
import { Building2, Plane, ParkingCircle } from 'lucide-react';
import type { EventLandingSectionsProps } from './_shared';

function formatDeadline(dateOnly: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOnly);
  if (!match) return dateOnly;
  const [, y, m, d] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (Number.isNaN(date.getTime())) return dateOnly;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

export function TravelSection({
  eventSlug,
  travelContent,
  venueParkingInfo,
}: Pick<
  EventLandingSectionsProps,
  'eventSlug' | 'travelContent' | 'venueParkingInfo'
>) {
  const hotels = travelContent?.hotels ?? [];
  const transitInfo = travelContent?.transitInfo?.trim() || null;
  const parkingInfo = venueParkingInfo?.trim() || null;

  if (hotels.length === 0 && !transitInfo && !parkingInfo) {
    return null;
  }

  return (
    <section
      className="bg-white py-16"
      aria-labelledby="travel-heading"
      data-testid="travel-section"
    >
      <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
        <h2
          id="travel-heading"
          className="mb-8 text-3xl font-bold text-gray-900"
        >
          Hotel &amp; Travel
        </h2>

        {hotels.length > 0 && (
          <div className="mb-10">
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-gray-500">
              Hotels
            </h3>
            <ul className="space-y-4" data-testid="travel-hotel-list">
              {hotels.map((hotel) => (
                <li
                  key={hotel.id}
                  className="flex flex-col gap-3 rounded-xl border border-gray-200 bg-gray-50 p-5 sm:flex-row sm:items-start sm:justify-between"
                  data-testid="travel-hotel-card"
                >
                  <div className="flex items-start gap-3">
                    <Building2
                      className="mt-0.5 h-6 w-6 shrink-0 text-nebula-600"
                      aria-hidden="true"
                    />
                    <div>
                      <p className="text-lg font-semibold text-gray-900">
                        {hotel.name}
                      </p>
                      {hotel.rate && (
                        <p className="mt-1 text-sm text-gray-700">
                          {hotel.rate}
                        </p>
                      )}
                      {hotel.bookingDeadline && (
                        <p className="mt-1 text-sm font-medium text-amber-700">
                          Book by {formatDeadline(hotel.bookingDeadline)}
                        </p>
                      )}
                      {hotel.address && (
                        <p className="mt-1 text-sm text-gray-500">
                          {hotel.address}
                        </p>
                      )}
                      {hotel.notes && (
                        <p className="mt-1 text-sm text-gray-500">
                          {hotel.notes}
                        </p>
                      )}
                    </div>
                  </div>
                  {hotel.bookingUrl && (
                    <a
                      href={hotel.bookingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full bg-nebula-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-nebula-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-400"
                    >
                      Book now
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {transitInfo && (
          <div className="mb-10">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
              <Plane className="h-4 w-4" aria-hidden="true" />
              Airport &amp; transit
            </h3>
            <p className="whitespace-pre-line text-sm leading-relaxed text-gray-700">
              {transitInfo}
            </p>
          </div>
        )}

        {parkingInfo && (
          <div>
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
              <ParkingCircle className="h-4 w-4" aria-hidden="true" />
              Parking
            </h3>
            <p className="whitespace-pre-line text-sm leading-relaxed text-gray-700">
              {parkingInfo}
            </p>
            <Link
              href={`/events/${eventSlug}/venue`}
              className="mt-2 inline-flex min-h-11 items-center text-sm font-medium text-nebula-600 hover:text-nebula-700"
            >
              Full venue details &amp; floor maps →
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}
