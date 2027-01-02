/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import Link from "next/link";
import { uniqueSponsorPaths } from "@/lib/sponsor-public-path";
import { isCommunityPartnerTier } from "@/lib/community-partners-core";
import { resolvePublicSponsorLogoUrl } from "@/lib/sponsor-logo";
import { filterPublicEventSponsors } from "@/lib/public-sponsors";
import { EVENT_METADATA_SELECT, eventSubpageMetadata } from "@/lib/event-metadata";
/* eslint-disable @next/next/no-img-element */

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: EVENT_METADATA_SELECT,
  });
  if (!event) return { title: "Event Not Found" };
  return eventSubpageMetadata(
    event,
    "Sponsors",
    "/sponsors",
    `The companies powering ${event.name}`
  );
}

export default async function SponsorsPage({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      sponsors: {
        select: {
          id: true,
          paid: true,
          pipelineStage: true,
          logoUrl: true,
          tierId: true,
          sponsor: {
            select: {
              companyName: true,
              logoUrl: true,
              description: true,
              website: true,
            },
          },
          tier: true,
          virtualBooth: { select: { isPublished: true } },
        },
      },
    },
  });

  if (!event) notFound();

  // Show paid sponsors regardless of stage. Unpaid sponsors are public only at COMMITTED or PAID;
  // every other unpaid stage remains organizer-only.
  const publicSponsors = filterPublicEventSponsors(event.sponsors);
  const paidSponsors = publicSponsors.filter((es) => !isCommunityPartnerTier(es.tier));
  const communityPartners = publicSponsors.filter((es) => isCommunityPartnerTier(es.tier));
  const sponsorPaths = uniqueSponsorPaths(
    eventSlug,
    event.sponsors.map((es) => ({ id: es.id, companyName: es.sponsor.companyName })),
  );

  const byTier = new Map<
    string,
    { tier: (typeof event.sponsors)[number]["tier"]; rows: typeof event.sponsors }
  >();
  for (const es of paidSponsors) {
    const entry = byTier.get(es.tierId) ?? { tier: es.tier, rows: [] as typeof event.sponsors };
    entry.rows.push(es);
    byTier.set(es.tierId, entry);
  }
  const groups = [...byTier.values()].sort((a, b) => {
    if (a.tier.kind !== b.tier.kind) return a.tier.kind === "ORGANIZING" ? -1 : 1;
    return a.tier.displayOrder - b.tier.displayOrder;
  });

  return (
    <div className="bg-white">
    <div className="container mx-auto px-4 py-12 text-neutral-900">
      <div className="text-center mb-10">
        <h1 className="text-2xl md:text-3xl font-bold mb-2">Sponsors</h1>
        <p className="text-neutral-500 mb-4">{event.name}</p>
        <Link
          href={`/events/${eventSlug}/sponsors/prospectus`}
          className="text-sm font-medium text-primary underline underline-offset-4 hover:no-underline"
        >
          Interested in sponsoring? See the prospectus →
        </Link>
      </div>

      {groups.length === 0 && communityPartners.length === 0 && (
        <p className="text-center text-neutral-500">Sponsors will be announced soon.</p>
      )}

      {groups.map(({ tier, rows }) => (
        <section key={tier.id} className="mb-14">
          <h2 className="text-xl font-bold mb-6 text-center">
            {tier.kind === "ORGANIZING" ? "Organizing Sponsors" : `${tier.name} Sponsors`}
          </h2>
          <div className="flex flex-wrap justify-center gap-6">
            {rows.map((es) => {
              const logo = resolvePublicSponsorLogoUrl({
                logoUrl: es.logoUrl || es.sponsor.logoUrl,
                companyName: es.sponsor.companyName,
              });
              return (
                <Link
                  key={es.id}
                  href={sponsorPaths.get(es.id) ?? `/events/${eventSlug}/sponsors/${es.id}`}
                  className="group flex w-64 flex-col items-center rounded-xl border border-neutral-200 bg-white p-6 text-center transition-shadow hover:shadow-md"
                >
                  {logo ? (
                    <img
                      src={logo}
                      alt={es.sponsor.companyName}
                      className="h-16 w-auto max-w-full object-contain"
                    />
                  ) : (
                    <div className="flex h-16 items-center justify-center text-lg font-semibold">
                      {es.sponsor.companyName}
                    </div>
                  )}
                  <p className="mt-3 font-medium group-hover:text-primary">{es.sponsor.companyName}</p>
                  {es.sponsor.description && (
                    <p className="mt-1 line-clamp-2 text-xs text-neutral-500">{es.sponsor.description}</p>
                  )}
                  {es.virtualBooth?.isPublished && (
                    <span className="mt-2 text-xs text-primary">Visit virtual booth →</span>
                  )}
                </Link>
              );
            })}
          </div>
        </section>
      ))}

      {communityPartners.length > 0 && (
        <section className="mb-14" aria-labelledby="community-partners-heading">
          <div className="mb-6 text-center">
            <h2 id="community-partners-heading" className="text-xl font-bold">
              Community Partners
            </h2>
            <p className="mt-1 text-sm text-neutral-500">
              Aligned community organizations supporting the event (logo placement; free tier).
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-4">
            {communityPartners.map((es) => {
              const logo = resolvePublicSponsorLogoUrl({
                logoUrl: es.logoUrl || es.sponsor.logoUrl,
                companyName: es.sponsor.companyName,
              });
              const website = es.sponsor.website;
              const inner = (
                <>
                  {logo ? (
                    <img
                      src={logo}
                      alt={es.sponsor.companyName}
                      className="h-12 w-auto max-w-full object-contain"
                    />
                  ) : (
                    <span className="text-center text-sm font-medium text-neutral-500">
                      {es.sponsor.companyName}
                    </span>
                  )}
                </>
              );
              const className =
                "flex h-20 w-40 items-center justify-center rounded-lg border border-dashed border-neutral-200 bg-white px-3 py-2";
              return website ? (
                <a
                  key={es.id}
                  href={website}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`${className} transition-shadow hover:shadow-sm`}
                  title={es.sponsor.companyName}
                >
                  {inner}
                </a>
              ) : (
                <div key={es.id} className={className} title={es.sponsor.companyName}>
                  {inner}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
    </div>
  );
}
