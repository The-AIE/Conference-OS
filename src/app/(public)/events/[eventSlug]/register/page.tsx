/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { CalendarClock, Ticket } from 'lucide-react';
import RegisterClient from './register-client';
import {
  getRegistrationAvailability,
  type RegistrationAvailability,
} from './availability';
import {
  cleanupExpiredPendingRegistrations,
  getTicketInventoryCounts,
} from './inventory';
import { captureReferralClickFromRequest } from '@/lib/referral-click-server';

interface RegisterPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
  searchParams?: Promise<{ ref?: string | string[] }>;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({ where: { slug: eventSlug } });
  return {
    title: event ? `Register — ${event.name}` : 'Register',
  };
}

export default async function RegisterPage({
  params,
  searchParams,
}: RegisterPageProps) {
  const { eventSlug } = await params;
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  await captureReferralClickFromRequest({
    refParam: resolvedSearchParams?.ref,
  });
  const now = new Date();

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      ticketTypes: {
        where: {
          AND: [
            {
              OR: [
                { saleStartsAt: null },
                { saleStartsAt: { lte: now } },
              ],
            },
            {
              OR: [{ saleEndsAt: null }, { saleEndsAt: { gte: now } }],
            },
          ],
        },
        orderBy: { createdAt: 'asc' },
      },
      discountCodes: {
        where: {
          OR: [{ expiresAt: null }, { expiresAt: { gte: new Date() } }],
        },
      },
      registrationQuestions: {
        where: { active: true },
        orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          label: true,
          helpText: true,
          type: true,
          options: true,
          required: true,
          displayOrder: true,
          ticketTypeIds: true,
          conditionalQuestionId: true,
          conditionalEquals: true,
        },
      },
    },
  });

  if (!event) {
    notFound();
  }

  await cleanupExpiredPendingRegistrations({ eventId: event.id }, now);
  const inventory = await getTicketInventoryCounts(
    event.ticketTypes,
    { eventId: event.id },
    now
  );
  const availableTicketTypes = event.ticketTypes
    .map((ticket) => ({
      ...ticket,
      sold: inventory.get(ticket.id)?.sold ?? 0,
      held: inventory.get(ticket.id)?.held ?? 0,
      remaining: inventory.get(ticket.id)?.remaining ?? ticket.quantity,
    }))
    .filter((ticket) => ticket.remaining > 0);
  const occupied = [...inventory.values()].reduce(
    (total, count) => total + count.occupied,
    0
  );

  const availability = getRegistrationAvailability({
    ticketSaleOpen: event.ticketSaleOpen,
    activeTicketTypeCount: availableTicketTypes.length,
  });

  if (availability !== 'open') {
    return (
      <RegistrationUnavailable
        eventName={event.name}
        eventSlug={event.slug}
        availability={availability}
      />
    );
  }

  return (
    <RegisterClient
      event={event}
      ticketTypes={availableTicketTypes}
      discountCodes={event.discountCodes}
      questions={event.registrationQuestions}
      registrationCount={occupied}
      totalCapacity={
        event.totalCapacity ??
        event.ticketTypes.reduce((total, ticket) => total + ticket.quantity, 0)
      }
    />
  );
}

function RegistrationUnavailable({
  eventName,
  eventSlug,
  availability,
}: {
  eventName: string;
  eventSlug: string;
  availability: Exclude<RegistrationAvailability, 'open'>;
}) {
  const salesClosed = availability === 'sales-closed';

  return (
    <main className="flex min-h-[70vh] items-center bg-gray-50 px-4 py-16 sm:px-6">
      <section
        aria-labelledby="registration-status-heading"
        className="mx-auto w-full max-w-2xl rounded-2xl border border-gray-200 bg-white p-8 text-center shadow-sm sm:p-12"
      >
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-nebula-50 text-nebula-700">
          {salesClosed ? (
            <CalendarClock aria-hidden="true" className="h-7 w-7" />
          ) : (
            <Ticket aria-hidden="true" className="h-7 w-7" />
          )}
        </div>
        <p className="mt-6 text-sm font-semibold uppercase tracking-wider text-nebula-700">
          {eventName}
        </p>
        <h1
          id="registration-status-heading"
          className="mt-2 text-3xl font-bold text-gray-950"
        >
          {salesClosed
            ? 'Registration is not open right now'
            : 'Ticket options are coming soon'}
        </h1>
        <p className="mx-auto mt-4 max-w-lg text-base leading-7 text-gray-600">
          {salesClosed
            ? 'The organizer has paused registration for this event. Check the event page for the latest details.'
            : 'Registration is enabled, but no ticket options are currently available. Please check back soon.'}
        </p>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <Link
            href={`/events/${eventSlug}`}
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-nebula-700 px-5 py-2.5 font-semibold text-white transition-colors hover:bg-nebula-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-600 focus-visible:ring-offset-2"
          >
            View event overview
          </Link>
          <Link
            href={`/events/${eventSlug}/schedule`}
            className="inline-flex min-h-11 items-center justify-center rounded-lg border border-gray-300 bg-white px-5 py-2.5 font-semibold text-gray-800 transition-colors hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-600 focus-visible:ring-offset-2"
          >
            View schedule
          </Link>
        </div>
      </section>
    </main>
  );
}
