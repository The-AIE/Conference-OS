/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { eventPageTitle } from "@/lib/page-title";
import GroupRegistrationClient from "./group-client";
import {
  cleanupExpiredPendingRegistrations,
  getTicketInventoryCounts,
} from "../inventory";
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

  // #1425: demoMode events do not sell tickets. Hide the group-purchase form
  // for new orders; existing accessToken views remain so an in-flight order
  // is not orphaned. Purchase enforcement is the server action + checkout
  // route — this is the matching page-level gate.
  if (!accessToken && event.demoMode === true) {
    return (
      <RegistrationUnavailable
        eventName={event.name}
        eventSlug={event.slug}
        availability="sales-closed"
      />
    );
  }

  // #784: block new native group checkout when third-party ticketing is on.
  // Existing orders (accessToken) remain manageable so in-flight purchases
  // are not orphaned if the organizer flips the switch mid-sale.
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
  // Group purchase only lists currently purchasable ladder tiers (#198).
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

  // #20: bind clickwrap to the TERMS version this page renders (ISO or "template").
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
