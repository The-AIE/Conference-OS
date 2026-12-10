/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { notFound, redirect } from 'next/navigation';
import RegisterClient from './register-client';
import {
  getRegistrationAvailability,
} from './availability';
import {
  cleanupExpiredPendingRegistrations,
  getTicketInventoryCounts,
} from '@/lib/inventory';
import { captureReferralClickFromRequest } from '@/lib/referral-click-server';
import {
  annotatePublicTicketsWithLadders,
  publicCatalogTicketTypeWhere,
} from '@/lib/public-tickets';
import { RegistrationUnavailable } from './registration-unavailable';
import {
  hasExternalTicketConfigured,
  isEventRegistrationClosed,
  readExternalTicketUrl,
} from '@/lib/external-ticket';
import { getTermsDocumentUpdatedAtForForm } from '@/lib/terms-acceptance';
import { EVENT_METADATA_SELECT, eventSubpageMetadata } from "@/lib/event-metadata";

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
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: EVENT_METADATA_SELECT,
  });
  if (!event) return { title: 'Register' };
  return eventSubpageMetadata(event, 'Register', '/register');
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
    select: {
      id: true, slug: true, name: true, startDate: true, endDate: true,
      timezone: true, status: true, externalTicketUrl: true,
      ticketSaleOpen: true, totalCapacity: true,
      ticketTypes: {
        select: {
          id: true, name: true, description: true, price: true, quantity: true,
          publishRemainingCount: true, isComped: true, isScholarship: true,
          saleStartsAt: true, saleEndsAt: true, tierGroup: true, tierOrder: true,
          tierProgressionRule: true,
        },
        // Include ladder siblings outside their sale windows so the UI can distinguish active, upcoming,
        // sold-out, and closed tiers.
        where: publicCatalogTicketTypeWhere(),
        orderBy: [{ tierGroup: 'asc' }, { tierOrder: 'asc' }, { createdAt: 'asc' }],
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

  // Disable native /register when a third-party ticket URL is configured. Redirect externally only
  // when the configured URL passes HTTPS validation.
  if (hasExternalTicketConfigured(event.externalTicketUrl)) {
    const external = readExternalTicketUrl(event.externalTicketUrl);
    if (external) {
      redirect(external);
    }
    return (
      <RegistrationUnavailable
        eventName={event.name}
        eventSlug={event.slug}
        availability="sales-closed"
      />
    );
  }

  await cleanupExpiredPendingRegistrations({ eventId: event.id }, now);
  const inventory = await getTicketInventoryCounts(
    event.ticketTypes,
    { eventId: event.id },
    now
  );
  const catalogTicketTypes = annotatePublicTicketsWithLadders(
    event.ticketTypes.map((ticket) => ({
      ...ticket,
      sold: inventory.get(ticket.id)?.sold ?? 0,
      held: inventory.get(ticket.id)?.held ?? 0,
      remaining: inventory.get(ticket.id)?.remaining ?? ticket.quantity,
    })),
    new Map(
      [...inventory.entries()].map(([id, count]) => [
        id,
        { occupied: count.occupied, remaining: count.remaining },
      ])
    ),
    now
  );
  const purchasableCount = catalogTicketTypes.filter((t) => t.purchasable).length;
  const occupied = [...inventory.values()].reduce(
    (total, count) => total + count.occupied,
    0
  );

  // Reject native registration for past, completed, or cancelled events even when ticketSaleOpen
  // remains enabled.
  if (
    isEventRegistrationClosed({
      status: event.status,
      endDate: event.endDate,
      now,
    })
  ) {
    return (
      <RegistrationUnavailable
        eventName={event.name}
        eventSlug={event.slug}
        availability="sales-closed"
      />
    );
  }

  const availability = getRegistrationAvailability({
    ticketSaleOpen: event.ticketSaleOpen,
    activeTicketTypeCount: purchasableCount,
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

  // Bind clickwrap acceptance to the TERMS version rendered here, using its ISO timestamp or
  // template.
  const termsDocumentUpdatedAt = await getTermsDocumentUpdatedAtForForm(prisma);

  return (
    <RegisterClient
      event={{
        id: event.id, slug: event.slug, name: event.name, startDate: event.startDate,
        endDate: event.endDate, timezone: event.timezone, status: event.status,
      }}
      ticketTypes={catalogTicketTypes}
      questions={event.registrationQuestions}
      registrationCount={occupied}
      totalCapacity={
        event.totalCapacity ??
        event.ticketTypes.reduce((total, ticket) => total + ticket.quantity, 0)
      }
      termsDocumentUpdatedAt={termsDocumentUpdatedAt}
    />
  );
}
