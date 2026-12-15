/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";
import { occupyingInventoryWhere } from "@/app/(public)/events/[eventSlug]/register/inventory-core";

type Seat = { id: string; ticketTypeId: string; ticketType: { quantity: number } };
/** Settlement and restoration reacquire the same inventory inside a serializable transaction. */
export async function invoiceSeatCapacity(tx: Prisma.TransactionClient, eventId: string, totalCapacity: number | null, seats: Seat[], seat: Seat, now: Date) {
  const id = { notIn: seats.map(row => row.id) };
  const ticketOccupied = await tx.registration.count({ where: { ...occupyingInventoryWhere({ ticketTypeId: seat.ticketTypeId }, now), id } });
  const eventOccupied = totalCapacity == null ? 0 : await tx.registration.count({ where: { ...occupyingInventoryWhere({ eventId }, now), id } });
  return { ticketSoldOut: ticketOccupied + seats.filter(row => row.ticketTypeId === seat.ticketTypeId).length > seat.ticketType.quantity,
    eventSoldOut: totalCapacity != null && eventOccupied + seats.length > totalCapacity };
}
