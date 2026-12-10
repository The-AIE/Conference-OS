/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { eventPageTitle } from "@/lib/page-title";
import GroupRegistrationClient from "./group-client";
import {
  cleanupExpiredPendingRegistrations,
  getTicketInventoryCounts,
} from "@/lib/inventory";
import { getRegistrationAvailability } from "../availability";
import { RegistrationUnavailable } from "../registration-unavailable";
import {
  filterPublicCatalogWithLadders,
  publicCatalogTicketTypeWhere,
} from "@/lib/public-tickets";
import {
  hasExternalTicketConfigured,
  readExternalTicketUrl,
} from "@/lib/external-ticket";
import { getTermsDocumentUpdatedAtForForm } from "@/lib/terms-acceptance";

export const dynamic = "force-dynamic";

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
  return {
    title: event
      ? eventPageTitle("Group registration", event.name)
      : "Group registration",
  };
}

export default async function GroupRegistrationPage({
  params,
  searchParams,
}: {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ order?: string }>;
}) {
  const { eventSlug } = await params;
  const { order: accessToken } = await searchParams;
  const now = new Date();

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      slug: true,
      name: true,
      startDate: true,
      timezone: true,
      ticketSaleOpen: true,
      externalTicketUrl: true,
      demoMode: true,
      totalCapacity: true,
      ticketTypes: {
        where: publicCatalogTicketTypeWhere(),
        orderBy: [{ tierGroup: "asc" }, { tierOrder: "asc" }, { createdAt: "asc" }],
        select: {
          id: true,
          name: true,
          description: true,
          price: true,
          quantity: true,
          isComped: true,
          isScholarship: true,
          saleStartsAt: true,
          saleEndsAt: true,
          tierGroup: true,
          tierOrder: true,
          tierProgressionRule: true,
        },
      },
    },
  });
  if (!event) notFound();

  // Hide new group purchases for demo events while preserving existing accessToken order views. This
  // mirrors server enforcement without orphaning in-flight orders.
  if (!accessToken && event.demoMode === true) {
    return (
      <RegistrationUnavailable
        eventName={event.name}
        eventSlug={event.slug}
        availability="sales-closed"
      />
    );
  }

  // Block new native group checkout when external ticketing is configured. Preserve existing order
  // management so switching providers does not orphan in-flight purchases.
  if (!accessToken && hasExternalTicketConfigured(event.externalTicketUrl)) {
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

  // Existing group orders must still be manageable even if public sales closed.
  const groupOrder = accessToken
    ? await prisma.groupOrder.findFirst({
        where: { accessToken, eventId: event.id },
        select: {
          accessToken: true,
          purchaserEmail: true,
          quantity: true,
          amountCents: true,
          paymentMethod: true,
          paymentStatus: true,
          status: true,
          claimExpiresAt: true,
          ticketType: { select: { name: true } },
          ticketOrder: {
            select: { invoice: { select: { accessToken: true } } },
          },
          seats: {
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              claimToken: true,
              inviteEmail: true,
              claimedAt: true,
              revokedAt: true,
              registration: {
                select: { firstName: true, lastName: true, email: true },
              },
            },
          },
        },
      })
    : null;

  if (groupOrder) {
    return (
      <GroupRegistrationClient
        event={{
          id: event.id,
          slug: event.slug,
          name: event.name,
          startDate: event.startDate,
          timezone: event.timezone,
          ticketSaleOpen: event.ticketSaleOpen,
          ticketTypes: [],
        }}
        groupOrder={JSON.parse(JSON.stringify(groupOrder))}
      />
    );
  }

  await cleanupExpiredPendingRegistrations({ eventId: event.id }, now);
  const inventory = await getTicketInventoryCounts(
    event.ticketTypes,
    { eventId: event.id },
    now
  );
  // List only currently purchasable ladder tiers for group orders.
  const availableTicketTypes = filterPublicCatalogWithLadders(
    event.ticketTypes,
    new Map(
      [...inventory.entries()].map(([id, count]) => [
        id,
        { occupied: count.occupied, remaining: count.remaining },
      ])
    ),
    now
  ).map((ticket) => ({
    id: ticket.id,
    name: ticket.name,
    description: ticket.description,
    price: ticket.price,
  }));

  const availability = getRegistrationAvailability({
    ticketSaleOpen: event.ticketSaleOpen,
    activeTicketTypeCount: availableTicketTypes.length,
  });

  if (availability !== "open") {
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
    <GroupRegistrationClient
      event={{
        id: event.id,
        slug: event.slug,
        name: event.name,
        startDate: event.startDate,
        timezone: event.timezone,
        ticketSaleOpen: event.ticketSaleOpen,
        ticketTypes: availableTicketTypes,
      }}
      groupOrder={null}
      termsDocumentUpdatedAt={termsDocumentUpdatedAt}
    />
  );
}
