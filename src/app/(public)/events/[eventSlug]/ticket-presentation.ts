/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import type { Event } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getCapacityAvailabilityMessage } from "@/lib/public-availability-messaging";
import { hasExternalTicketConfigured, isEventRegistrationClosed, resolvePublicTicketCta } from "@/lib/external-ticket";
import { annotatePublicTicketsWithLadders, type PublicPurchasableTicketFields } from "@/lib/public-tickets";
import { getTicketInventoryCounts, occupyingInventoryWhere } from "./register/inventory";

type TicketEvent = Pick<Event,
  "id" | "ticketSaleOpen" | "externalTicketUrl" | "status" | "endDate" | "totalCapacity"
> & {
  ticketTypes: PublicPurchasableTicketFields[];
  _count: { registrations: number };
};

/** Shared landing/composed ticket state. Inventory stays lazy for the recording-only path. */
export async function loadEventTicketPresentation(
  event: TicketEvent,
  eventSlug: string,
  now: Date,
) {
  // Resolve the common public ticket CTA before inventory loading. External and closed-event CTAs
  // can skip aggregates; paused native sales still need authoritative live capacity copy.
  const ticketCta = resolvePublicTicketCta({
    eventSlug,
    ticketSaleOpen: event.ticketSaleOpen,
    externalTicketUrl: event.externalTicketUrl,
    status: event.status,
    endDate: event.endDate,
    now,
  });

  // Share one registration-closed predicate across capacity copy, ticket actions, and hero sharing.
  const registrationClosed = isEventRegistrationClosed({
    status: event.status,
    endDate: event.endDate,
    now,
  });
  // Always surface capacity copy when closed (including uncapped), so past
  // events never omit the closed state or fall through to "Registration open".
  let capacity: Promise<ReturnType<typeof getCapacityAvailabilityMessage> | null> | undefined;
  const loadCapacityAvailability = () => capacity ??= (async () => {
    const capacityOccupied =
      !hasExternalTicketConfigured(event.externalTicketUrl) &&
      !registrationClosed &&
      (event.totalCapacity ?? 0) > 0
        ? await prisma.registration.count({
            where: occupyingInventoryWhere({ eventId: event.id }, now),
          })
        : event._count.registrations;
    const capacityAvailability = (!hasExternalTicketConfigured(event.externalTicketUrl) &&
        event.totalCapacity) ||
      registrationClosed
        ? getCapacityAvailabilityMessage({
            capacity: event.totalCapacity,
            occupied: capacityOccupied,
            registrationClosed,
          })
        : null;
    return !event.ticketSaleOpen && capacityAvailability?.message === "Registration open"
      ? null
      : capacityAvailability;
  })();
  // Share /register's purchasable-inventory gate across both render paths so sold-out or
  // out-of-window tickets never expose a purchase action.
  const loadHasPurchasableTicketTypes = async (): Promise<boolean> => {
    if (
      ticketCta.kind !== "native" ||
      (await loadCapacityAvailability())?.state === "sold-out"
    ) {
      return false;
    }
    const ticketInventory = await getTicketInventoryCounts(
      event.ticketTypes,
      { eventId: event.id },
      now,
    );
    return annotatePublicTicketsWithLadders(
      event.ticketTypes.map((ticket) => ({
        ...ticket,
        remaining: ticketInventory.get(ticket.id)?.remaining ?? ticket.quantity,
      })),
      new Map(
        [...ticketInventory.entries()].map(([id, count]) => [
          id,
          { occupied: count.occupied, remaining: count.remaining },
        ]),
      ),
      now,
    ).some((ticket) => ticket.purchasable);
  };

  return {
    ticketCta,
    registrationClosed,
    loadCapacityAvailability,
    loadHasPurchasableTicketTypes,
  };
}
