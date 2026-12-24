/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from "next/link";
import { uniqueSponsorPaths } from "@/lib/sponsor-public-path";
import { resolvePublicSponsorLogoUrl } from "@/lib/sponsor-logo";
import { type EventLandingSectionsProps } from "./_shared";

export function SponsorsSection(props: EventLandingSectionsProps) {
  const { eventSlug, sponsorsByTier, communityPartners = [], sponsorPaths: precomputedPaths } = props;
  if (sponsorsByTier.length === 0 && communityPartners.length === 0) return null;
  // Prefer full-event paths from the page loader so unshown sponsors that share
  // a slug still force CUID disambiguation; fall back to visible rows.
  const sponsorPaths = precomputedPaths
    ? new Map(Object.entries(precomputedPaths))
    : uniqueSponsorPaths(eventSlug, [
        ...sponsorsByTier.map((es) => ({ id: es.id, companyName: es.sponsor.companyName })),
        ...communityPartners.map((partner) => ({ id: partner.id, companyName: partner.companyName })),
      ]);
  return (
    <>
      {sponsorsByTier.length > 0 && (
        <section className="bg-white py-16" aria-labelledby="sponsors-heading">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mb-8 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <h2 id="sponsors-heading" className="text-3xl font-bold text-gray-900">
                Our Sponsors
              </h2>
              <Link
                href={`/events/${eventSlug}/sponsors`}
                className="inline-flex min-h-11 items-center text-sm font-semibold text-nebula-600 hover:text-nebula-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
              >
                Our sponsors →
              </Link>
            </div>
            <div
              className="overflow-x-auto overscroll-x-contain pb-2 [-ms-overflow-style:none] [scrollbar-width:thin]"
              role="region"
              aria-label="Sponsor logos"
              tabIndex={0}
            >
              <ul className="flex w-max min-w-full items-center gap-6 px-1">
                {sponsorsByTier.map((es) => {
                  const logo = resolvePublicSponsorLogoUrl({
                    logoUrl: es.logoUrl || es.sponsor.logoUrl,
                    companyName: es.sponsor.companyName,
                  });
                  const href = sponsorPaths.get(es.id) ?? `/events/${eventSlug}/sponsors/${es.id}`;
                  return (
                    <li key={es.id} className="shrink-0">
                      <Link
                        href={href}
                        className="flex h-24 w-40 items-center justify-center rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 transition-shadow hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
                        title={es.sponsor.companyName}
                      >
                        {logo ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={logo}
                            alt={es.sponsor.companyName}
                            width={160}
                            height={56}
                            loading="lazy"
                            decoding="async"
                            className="max-h-14 w-auto max-w-full object-contain"
                          />
                        ) : (
                          <span className="text-center text-sm font-semibold text-gray-700">
                            {es.sponsor.companyName}
                          </span>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </section>
      )}

      {communityPartners.length > 0 && (
        <section
          className="bg-gray-50 py-12"
          aria-labelledby="community-partners-heading"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mb-6 text-center">
              <h2
                id="community-partners-heading"
                className="text-2xl font-bold text-gray-900"
              >
                Community Partners
              </h2>
              <p className="mt-1 text-sm text-gray-500">
                Community organizations supporting the event
              </p>
            </div>
            <ul className="flex flex-wrap items-center justify-center gap-4">
              {communityPartners.map((partner) => {
                const logo = resolvePublicSponsorLogoUrl({
                  logoUrl: partner.logoUrl,
                  companyName: partner.companyName,
                });
                const className =
                  'flex h-16 w-36 items-center justify-center rounded-lg border border-dashed border-gray-300 bg-white px-3 py-2';
                const content = logo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={logo}
                    alt={partner.companyName}
                    width={120}
                    height={40}
                    loading="lazy"
                    decoding="async"
                    className="max-h-10 w-auto max-w-full object-contain opacity-90"
                  />
                ) : (
                  <span className="text-center text-xs font-medium text-gray-600">
                    {partner.companyName}
                  </span>
                );
                return (
                  <li key={partner.id}>
                    {partner.website ? (
                      <a
                        href={partner.website}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`${className} transition-shadow hover:shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600`}
                        title={partner.companyName}
                      >
                        {content}
                      </a>
                    ) : (
                      <div className={className} title={partner.companyName}>
                        {content}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      )}
    </>
  );
}
