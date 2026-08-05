/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * "Convince Your Boss" — per-event manager-approval letter generator (#1062).
 *
 * Server-rendered and indexable: "how do I convince my boss to send me to
 * <conference>" is a real query and an answer-engine surface, so the letter and
 * its facts must exist in the HTML rather than being assembled client-side.
 *
 * Gated on EventJustificationConfig.enabled, which defaults false — publishing
 * an event never silently creates this URL.
 */

import { notFound } from 'next/navigation';
import Link from 'next/link';
import { prisma } from '@/lib/db';
import { eventPageTitle } from '@/lib/page-title';
import { resolvePublicTicketCta } from '@/lib/external-ticket';
import {
  composeJustificationLetter,
  resolveJustificationConfig,
  type JustificationTicketFacts,
} from '@/lib/justification-letter';
import { ConvinceYourBossClient } from './convince-your-boss-client';

interface Props {
  params: Promise<{ eventSlug: string }>;
}

/**
 * Tiers a visitor could actually buy right now.
 *
 * Ordered in-person-first, then cheapest — the first entry is what the letter
 * quotes by default, and defaulting an in-person conference to its cheap
 * virtual pass would undersell the ask. Scholarship and comped tiers are
 * excluded: neither is something you ask a manager to approve.
 */
function onSaleTicketTypes(
  ticketTypes: {
    name: string;
    price: number;
    quantity: number;
    sold: number;
    saleStartsAt: Date | null;
    saleEndsAt: Date | null;
    isScholarship: boolean;
    isComped: boolean;
    isVirtual: boolean;
  }[],
  now: Date
): JustificationTicketFacts[] {
  return ticketTypes
    .filter((t) => !t.isScholarship && !t.isComped)
    .filter((t) => t.quantity - t.sold > 0)
    .filter((t) => !t.saleStartsAt || t.saleStartsAt.getTime() <= now.getTime())
    .filter((t) => !t.saleEndsAt || t.saleEndsAt.getTime() > now.getTime())
    .sort((a, b) => {
      if (a.isVirtual !== b.isVirtual) return a.isVirtual ? 1 : -1;
      return a.price - b.price;
    })
    .map((t) => ({ name: t.name, price: t.price, saleEndsAt: t.saleEndsAt }));
}

async function loadEvent(eventSlug: string) {
  return prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      startDate: true,
      endDate: true,
      timezone: true,
      websiteUrl: true,
      supportEmail: true,
      ticketSaleOpen: true,
      externalTicketUrl: true,
      venue: { select: { name: true, city: true, state: true } },
      justificationConfig: true,
      ticketTypes: {
        select: {
          name: true,
          price: true,
          quantity: true,
          sold: true,
          saleStartsAt: true,
          saleEndsAt: true,
          isScholarship: true,
          isComped: true,
          isVirtual: true,
        },
      },
    },
  });
}

export async function generateMetadata({ params }: Props) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, justificationConfig: { select: { enabled: true } } },
  });

  if (!event?.justificationConfig?.enabled) {
    // Don't advertise a page that 404s.
    return { title: 'Not found', robots: { index: false, follow: false } };
  }

  return {
    title: eventPageTitle('Convince your boss', event.name),
    description: `Generate a ready-to-send request letter asking your manager to approve your attendance at ${event.name}.`,
  };
}

export default async function ConvinceYourBossPage({ params }: Props) {
  const { eventSlug } = await params;
  const event = await loadEvent(eventSlug);

  if (!event) notFound();
  if (!event.justificationConfig?.enabled) notFound();
  if (event.status === 'DRAFT' || event.status === 'CANCELLED') notFound();

  const now = new Date();
  const tickets = onSaleTicketTypes(event.ticketTypes, now);
  const config = resolveJustificationConfig(event.justificationConfig, event);

  const eventFacts = {
    name: event.name,
    startDate: event.startDate,
    endDate: event.endDate,
    timezone: event.timezone,
    websiteUrl: event.websiteUrl,
    supportEmail: event.supportEmail,
    venue: event.venue,
  };

  // Render a complete letter server-side so the page has real content for
  // crawlers and for anyone with JS disabled; the client then recomposes it
  // live as the reader types.
  const initialLetter = composeJustificationLetter({
    event: eventFacts,
    ticket: tickets[0] ?? null,
    config,
    form: { attendeeName: '', role: '', managerName: '', goal: '' },
    now,
  });

  const cta = resolvePublicTicketCta({
    eventSlug: event.slug,
    ticketSaleOpen: event.ticketSaleOpen,
    externalTicketUrl: event.externalTicketUrl,
    status: event.status,
    endDate: event.endDate,
    now,
  });

  return (
    <div className="min-h-screen bg-gradient-to-b from-nebula-50/80 via-white to-gray-50">
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 lg:py-16">
        <p className="text-xs font-semibold uppercase tracking-widest text-nebula-600">
          Employer approval
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-gray-900 sm:text-4xl">
          Get your employer to send you.
        </h1>
        <p className="mt-4 text-lg text-gray-600">
          Most employers cover {event.name}{' '}
          out of a professional development budget. Fill in a few fields and
          we&apos;ll draft the request for you — copy it, paste it, send it.
        </p>

        <ConvinceYourBossClient
          event={eventFacts}
          tickets={tickets}
          config={config}
          initialLetter={initialLetter}
        />

        <div className="mt-12 rounded-lg border border-gray-200 bg-white p-6 text-center">
          <h2 className="text-lg font-semibold text-gray-900">
            Approval in hand?
          </h2>
          {cta.kind === 'hidden' ? (
            <p className="mt-2 text-sm text-gray-600">
              Registration for {event.name} isn&apos;t open yet.{' '}
              <Link
                href={`/events/${event.slug}`}
                className="font-medium text-nebula-600 hover:underline"
              >
                See the event page
              </Link>{' '}
              for updates.
            </p>
          ) : (
            <Link
              href={cta.href}
              {...(cta.external
                ? { target: '_blank', rel: 'noopener noreferrer' }
                : {})}
              className="mt-4 inline-block rounded-md bg-nebula-600 px-6 py-3 font-medium text-white transition hover:bg-nebula-700"
            >
              Register for {event.name}
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
