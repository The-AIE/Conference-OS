'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { normalizeExternalTicketUrl } from "@/lib/external-ticket";
import { resolveTicketRoleFields, type TicketRoleKind } from "@/lib/ticket-role";
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';

export async function createTicketType(
  eventId: string,
  data: {
    name: string;
    description: string | null;
    price: number;
    quantity: number;
    isScholarship: boolean;
    isComped: boolean;
    isVirtual: boolean;
    isVendor?: boolean;
    roleKind?: TicketRoleKind;
    saleStartsAt: Date | null;
    saleEndsAt: Date | null;
    espTagId: string | null;
  }
) {
  await requireEventPermission("event:manage", { eventId });

  const roleFields = resolveTicketRoleFields({
    roleKind: data.roleKind,
    isVendor: data.isVendor,
  });

  const ticketType = await prisma.ticketType.create({
    data: {
      eventId,
      name: data.name,
      description: data.description,
      price: data.price,
      quantity: data.quantity,
      isScholarship: data.isScholarship,
      isComped: data.isComped,
      isVirtual: data.isVirtual,
      isVendor: roleFields.isVendor,
      roleKind: roleFields.roleKind,
      saleStartsAt: data.saleStartsAt,
      saleEndsAt: data.saleEndsAt,
      espTagId: data.espTagId,
    },
  });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });

  if (event) {
    revalidatePath(`/organizer/events/${event.slug}/settings`);
  }
  invalidatePublicTicketRemainingCounts();

  return ticketType;
}

export async function updateTicketType(
  ticketTypeId: string,
  data: Partial<{
    name: string;
    description: string | null;
    price: number;
    quantity: number;
    isScholarship: boolean;
    isComped: boolean;
    isVirtual: boolean;
    isVendor: boolean;
    roleKind: TicketRoleKind;
    saleStartsAt: Date | null;
    saleEndsAt: Date | null;
    espTagId: string | null;
  }>
) {
  await requireEventPermission("event:manage", { resource: "ticketType", id: ticketTypeId });

  const roleFields =
    data.roleKind !== undefined || data.isVendor !== undefined
      ? resolveTicketRoleFields({
          roleKind: data.roleKind,
          isVendor: data.isVendor,
        })
      : null;

  const { roleKind: _rk, isVendor: _iv, ...rest } = data;
  const ticketType = await prisma.ticketType.update({
    where: { id: ticketTypeId },
    data: {
      ...rest,
      ...(roleFields
        ? { roleKind: roleFields.roleKind, isVendor: roleFields.isVendor }
        : {}),
    },
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${ticketType.event.slug}/settings`);
  invalidatePublicTicketRemainingCounts();
  return ticketType;
}

export async function deleteTicketType(ticketTypeId: string) {
  await requireEventPermission("event:manage", { resource: "ticketType", id: ticketTypeId });

  const ticketType = await prisma.ticketType.delete({
    where: { id: ticketTypeId },
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${ticketType.event.slug}/settings`);
  invalidatePublicTicketRemainingCounts();
  return ticketType;
}

export async function updateEventTicketConfig(
  eventId: string,
  data: {
    totalCapacity: number | null;
    ticketSaleOpen: boolean;
    externalTicketUrl: string | null;
    ticketTransfersEnabled: boolean;
    /**
     * Accept the legacy cutoff input for wire compatibility but never persist it. Enforce the canonical
     * refundTransferDeadlineInstant instead.
     */
    ticketTransferCutoffAt?: Date | null;
  }
) {
  await requireEventPermission("event:manage", { eventId });

  let externalTicketUrl: string | null;
  try {
    externalTicketUrl = normalizeExternalTicketUrl(data.externalTicketUrl);
  } catch (error) {
    throw new Error(
      error instanceof Error ? error.message : 'Invalid external ticket URL'
    );
  }

  // ticketTransferCutoffAt is inert. Do not persist it even when a forged request supplies it,
  // because form visibility is not a security boundary.
  const updated = await prisma.event.update({
    where: { id: eventId },
    data: {
      totalCapacity: data.totalCapacity,
      ticketSaleOpen: data.ticketSaleOpen,
      externalTicketUrl,
      ticketTransfersEnabled: data.ticketTransfersEnabled,
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  revalidatePath(`/events/${updated.slug}`);
  revalidatePath(`/events/${updated.slug}/register`);
  invalidatePublicTicketRemainingCounts();
  return updated;
}
