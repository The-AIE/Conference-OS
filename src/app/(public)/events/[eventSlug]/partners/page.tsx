/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { Handshake } from 'lucide-react';
import { eventPageTitle } from '@/lib/page-title';
import { listPublicCommunityPartners } from '@/lib/community-partners';
import { mapPartnersForPublicPage } from '@/lib/public-partners';
/* eslint-disable @next/next/no-img-element */

/**
 * Public Partners page (#736).
 *
 * Lists free-tier Community Partner EventSponsors managed by organizers under
 * `/organizer/events/[slug]/community-partners`. Styling matches the Community
 * Partners section on the sponsors page (logo + name/link cards).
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
    description: `Community organizations supporting ${event.name}`,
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
    select: { id: true, name: true },
  });
  if (!event) notFound();

  const rawPartners = await listPublicCommunityPartners(event.id);
  const partners = mapPartnersForPublicPage(rawPartners);

  return (
    <div className="bg-white">
      <div className="container mx-auto px-4 py-12 text-neutral-900">
        <div className="mb-10 text-center">
          <h1 className="mb-2 text-2xl font-bold md:text-3xl">Partners</h1>
          <p className="text-neutral-500">{event.name}</p>
          <p className="mx-auto mt-2 max-w-xl text-sm text-neutral-500">
            Aligned community organizations supporting the event (logo placement;
            free tier).
          </p>
        </div>

        {partners.length === 0 ? (
          <div className="rounded-xl border border-dashed border-neutral-200 px-6 py-12 text-center">
            <Handshake
              className="mx-auto mb-3 h-8 w-8 text-neutral-300"
              aria-hidden={true}
            />
            <p className="font-medium">Partners will be announced soon</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-neutral-500">
              Community partners for this event have not been published yet. See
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
          <section aria-labelledby="partners-heading">
            <h2 id="partners-heading" className="sr-only">
              Community partners
            </h2>
            <ul className="flex flex-wrap justify-center gap-4">
              {partners.map((partner) => {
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

                return (
                  <li key={partner.id}>
                    {partner.website ? (
                      <a
                        href={partner.website}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`${className} transition-shadow hover:shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-500`}
                        title={partner.companyName}
                      >
                        {inner}
                      </a>
                    ) : (
                      <div
                        className={className}
                        title={partner.companyName}
                      >
                        {inner}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
