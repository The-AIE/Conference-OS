/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { Handshake } from 'lucide-react';
import { eventPageTitle } from '@/lib/page-title';
import { listPublicPartnersByKind } from '@/lib/community-partners';
import { mapPartnersForPublicPage } from '@/lib/public-partners';
import { getPartnerPagePaths } from '@/lib/partner-discount-code-server';
import {
  PARTNER_GROUP_BLURB,
  PARTNER_GROUP_LABEL,
  PARTNER_KINDS,
} from '@/lib/community-partners-core';
/* eslint-disable @next/next/no-img-element */

/**
 * List organizer-managed free-tier partners with media partners before community partners. Render
 * each kind in a labeled section only when it has entries, using the same logo and link cards as
 * the sponsor page.
 */

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  if (!event) return { title: 'Event Not Found' };
  return {
    title: eventPageTitle('Partners', event.name),
    description: `Media and community partners supporting ${event.name}`,
  };
}

export default async function PartnersPage({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, status: true, visibility: true, demoMode: true },
  });
  if (!event) notFound();

  const [rawByKind, pagePaths] = await Promise.all([
    listPublicPartnersByKind(event.id),
    getPartnerPagePaths(event.id, eventSlug),
  ]);
  const groups = PARTNER_KINDS.map((kind) => ({
    kind,
    label: PARTNER_GROUP_LABEL[kind],
    blurb: PARTNER_GROUP_BLURB[kind],
    partners: mapPartnersForPublicPage(rawByKind[kind]),
  })).filter((group) => group.partners.length > 0);

  const totalPartners = groups.reduce((n, g) => n + g.partners.length, 0);

  return (
    <div className="bg-white">
      <div className="container mx-auto px-4 py-12 text-neutral-900">
        <div className="mb-10 text-center">
          <h1 className="mb-2 text-2xl font-bold md:text-3xl">Partners</h1>
          <p className="text-neutral-500">{event.name}</p>
          <p className="mx-auto mt-2 max-w-xl text-sm text-neutral-500">
            Publications and community organizations supporting the event (logo
            placement; free tier).
          </p>
        </div>

        {event.status === 'PUBLISHED' && event.visibility !== 'PRIVATE' && !event.demoMode && (
          <p className="mb-8 text-center">
            <Link href={`/events/${eventSlug}/community-partners/apply`} className="font-medium text-primary underline underline-offset-4">
              Apply to be a community partner
            </Link>
          </p>
        )}

        {totalPartners === 0 ? (
          <div className="rounded-xl border border-dashed border-neutral-200 px-6 py-12 text-center">
            <Handshake
              className="mx-auto mb-3 h-8 w-8 text-neutral-300"
              aria-hidden={true}
            />
            <p className="font-medium">Partners will be announced soon</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-neutral-500">
              Partners for this event have not been published yet. See
              the{' '}
              <Link
                href={`/events/${eventSlug}/sponsors`}
                className="font-medium text-primary underline underline-offset-4 hover:no-underline"
              >
                sponsors page
              </Link>{' '}
              for paid partners, or{' '}
              <Link
                href={`/events/${eventSlug}`}
                className="font-medium text-primary underline underline-offset-4 hover:no-underline"
              >
                return to the event home
              </Link>
              .
            </p>
          </div>
        ) : (
          groups.map((group) => (
          <section
            key={group.kind}
            aria-labelledby={`partners-heading-${group.kind}`}
            className="mb-12 last:mb-0"
          >
            <div className="mb-6 text-center">
              <h2
                id={`partners-heading-${group.kind}`}
                className="text-lg font-semibold"
              >
                {group.label}
              </h2>
              <p className="mt-1 text-sm text-neutral-500">{group.blurb}</p>
            </div>
            <ul className="flex flex-wrap justify-center gap-4">
              {group.partners.map((partner) => {
                const className =
                  'flex h-20 w-40 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-neutral-200 bg-white px-3 py-2';
                const inner = (
                  <>
                    {partner.logoUrl ? (
                      <img
                        src={partner.logoUrl}
                        alt={partner.companyName}
                        className="h-12 w-auto max-w-full object-contain"
                      />
                    ) : (
                      <span className="text-center text-sm font-medium text-neutral-500">
                        {partner.companyName}
                      </span>
                    )}
                    {partner.logoUrl ? (
                      <span className="line-clamp-1 text-center text-xs font-medium text-neutral-600">
                        {partner.companyName}
                      </span>
                    ) : null}
                  </>
                );

                // #27: each card opens the partner's own page.
                return (
                  <li key={partner.id}>
                    <Link
                      href={
                        pagePaths.get(partner.id) ??
                        `/events/${eventSlug}/partners/${partner.id}`
                      }
                      className={`${className} transition-shadow hover:shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-500`}
                      title={partner.companyName}
                    >
                      {inner}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
          ))
        )}
      </div>
    </div>
  );
}
