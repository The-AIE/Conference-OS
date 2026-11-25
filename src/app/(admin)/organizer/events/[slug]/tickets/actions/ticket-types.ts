'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "@/lib/db";
import { requireEventPermission, requireSiteAdmin } from "@/lib/event-permission";
import { getTicketInventoryCounts } from "@/app/(public)/events/[eventSlug]/register/inventory";
import { isTicketRoleKind, resolveTicketRoleFields, type TicketRoleKind } from "@/lib/ticket-role";
import { assignTierOrdersByPosition, normalizeTierGroup, validateLadderMembership, type TierProgressionRule } from "@/lib/ticket-tiers";
import { log, revalidateEventTickets } from "./_shared";

interface CreateTicketTypeInput {
  eventId: string;
  name: string;
  description?: string;
  price: number;
  quantity: number;
  isVirtual: boolean;
  publishRemainingCount?: boolean;
  /** @deprecated Prefer roleKind; kept for back-compat and vendor-class filters. */
  isVendor?: boolean;
  /** #48 audience class for reply-to routing and messaging. */
  roleKind?: TicketRoleKind;
  saleStartsAt?: Date;
  saleEndsAt?: Date;
  /** #198 ladder membership key; null/empty = standalone. */
  tierGroup?: string | null;
  /** #198 1-based order within tierGroup. */
  tierOrder?: number | null;
  /** #198 progression rule; required when tierGroup is set. */
  tierProgressionRule?: TierProgressionRule | null;
}

interface UpdateTicketTypeInput {
  id: string;
  name?: string;
  description?: string;
  price?: number;
  quantity?: number;
  isVirtual?: boolean;
  publishRemainingCount?: boolean;
  /** @deprecated Prefer roleKind; kept for back-compat and vendor-class filters. */
  isVendor?: boolean;
  /** #48 audience class for reply-to routing and messaging. */
  roleKind?: TicketRoleKind;
  saleStartsAt?: Date | null;
  saleEndsAt?: Date | null;
  /** #198 ladder membership key; null/empty = standalone. */
  tierGroup?: string | null;
  /** #198 1-based order within tierGroup. */
  tierOrder?: number | null;
  /** #198 progression rule; required when tierGroup is set. */
  tierProgressionRule?: TierProgressionRule | null;
}

async function loadLadderSiblings(eventId: string, excludeId?: string) {
  const rows = await prisma.ticketType.findMany({
    where: { eventId, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: {
      id: true,
      tierGroup: true,
      tierOrder: true,
      tierProgressionRule: true,
    },
  });
  return rows.map((row) => ({
    id: row.id,
    tierGroup: row.tierGroup,
    tierOrder: row.tierOrder,
    tierProgressionRule: row.tierProgressionRule as TierProgressionRule | null,
  }));
}

export async function createTicketType(input: CreateTicketTypeInput) {
  try {
    await requireEventPermission('event:manage', { eventId: input.eventId });

    if (!input.name || input.name.trim().length === 0) {
      return { error: 'Ticket type name is required' };
    }

    if (input.price < 0) {
      return { error: 'Price cannot be negative' };
    }

    if (input.quantity < 0) {
      return { error: 'Quantity cannot be negative' };
    }

    if (input.roleKind !== undefined && !isTicketRoleKind(input.roleKind)) {
      return { error: 'Choose a valid ticket role' };
    }

    if (
      input.publishRemainingCount !== undefined &&
      typeof input.publishRemainingCount !== 'boolean'
    ) {
      return { error: 'Choose whether to publish seats remaining' };
    }

    const { roleKind, isVendor } = resolveTicketRoleFields({
      roleKind: input.roleKind,
      isVendor: input.isVendor,
    });

    const siblings = await loadLadderSiblings(input.eventId);
    const ladder = validateLadderMembership(
      {
        tierGroup: input.tierGroup,
        tierOrder: input.tierOrder,
        tierProgressionRule: input.tierProgressionRule,
      },
      siblings
    );
    if (!ladder.ok) return { error: ladder.error };

    const ticketType = await prisma.ticketType.create({
      data: {
        eventId: input.eventId,
        name: input.name.trim(),
        description: input.description?.trim(),
        price: input.price,
        quantity: input.quantity,
        isVirtual: input.isVirtual,
        publishRemainingCount: input.publishRemainingCount === true,
        isVendor,
        roleKind,
        saleStartsAt: input.saleStartsAt,
        saleEndsAt: input.saleEndsAt,
        tierGroup: ladder.tierGroup,
        tierOrder: ladder.tierOrder,
        tierProgressionRule: ladder.tierProgressionRule,
      },
    });

    await revalidateEventTickets(input.eventId);
    return { data: ticketType };
  } catch (error) {
    log.error('Error creating ticket type:', error);
    return { error: 'Failed to create ticket type' };
  }
}

export async function updateTicketType(input: UpdateTicketTypeInput) {
  try {
    await requireSiteAdmin();

    if (input.name !== undefined && input.name.trim().length === 0) {
      return { error: 'Ticket type name cannot be empty' };
    }

    if (input.price !== undefined && input.price < 0) {
      return { error: 'Price cannot be negative' };
    }

    if (input.quantity !== undefined && input.quantity < 0) {
      return { error: 'Quantity cannot be negative' };
    }

    if (input.roleKind !== undefined && !isTicketRoleKind(input.roleKind)) {
      return { error: 'Choose a valid ticket role' };
    }

    if (
      input.publishRemainingCount !== undefined &&
      typeof input.publishRemainingCount !== 'boolean'
    ) {
      return { error: 'Choose whether to publish seats remaining' };
    }

    const ticketType = await prisma.ticketType.findUnique({
      where: { id: input.id },
    });

    if (!ticketType) {
      return { error: 'Ticket type not found' };
    }

    const inventory = await getTicketInventoryCounts([ticketType], {
      eventId: ticketType.eventId,
    });
    const occupied = inventory.get(ticketType.id)?.occupied ?? 0;
    if (input.quantity !== undefined && input.quantity < occupied) {
      return {
        error: `Cannot reduce quantity below ${occupied} sold or reserved tickets`,
      };
    }

    // roleKind is source of truth when provided; otherwise derive from isVendor
    // so legacy vendor-class updates keep working (#48).
    const roleFields =
      input.roleKind !== undefined || input.isVendor !== undefined
        ? resolveTicketRoleFields({
            roleKind: input.roleKind,
            isVendor: input.isVendor,
          })
        : null;

    const ladderTouched =
      input.tierGroup !== undefined ||
      input.tierOrder !== undefined ||
      input.tierProgressionRule !== undefined;
    let ladderData: {
      tierGroup: string | null;
      tierOrder: number | null;
      tierProgressionRule: TierProgressionRule | null;
    } | null = null;
    if (ladderTouched) {
      const siblings = await loadLadderSiblings(ticketType.eventId, ticketType.id);
      const ladder = validateLadderMembership(
        {
          id: ticketType.id,
          tierGroup:
            input.tierGroup !== undefined
              ? input.tierGroup
              : ticketType.tierGroup,
          tierOrder:
            input.tierOrder !== undefined
              ? input.tierOrder
              : ticketType.tierOrder,
          tierProgressionRule:
            input.tierProgressionRule !== undefined
              ? input.tierProgressionRule
              : (ticketType.tierProgressionRule as TierProgressionRule | null),
        },
        siblings
      );
      if (!ladder.ok) return { error: ladder.error };
      ladderData = {
        tierGroup: ladder.tierGroup,
        tierOrder: ladder.tierOrder,
        tierProgressionRule: ladder.tierProgressionRule,
      };
    }

    const updated = await prisma.ticketType.update({
      where: { id: input.id },
      data: {
        name: input.name !== undefined ? input.name.trim() : undefined,
        description:
          input.description !== undefined
            ? input.description.trim() || null
            : undefined,
        price: input.price,
        quantity: input.quantity,
        isVirtual: input.isVirtual,
        publishRemainingCount: input.publishRemainingCount,
        ...(roleFields
          ? { isVendor: roleFields.isVendor, roleKind: roleFields.roleKind }
          : {}),
        saleStartsAt: input.saleStartsAt,
        saleEndsAt: input.saleEndsAt,
        ...(ladderData
          ? {
              tierGroup: ladderData.tierGroup,
              tierOrder: ladderData.tierOrder,
              tierProgressionRule: ladderData.tierProgressionRule,
            }
          : {}),
      },
    });

    await revalidateEventTickets(ticketType.eventId);
    return { data: updated };
  } catch (error) {
    log.error('Error updating ticket type:', error);
    return { error: 'Failed to update ticket type' };
  }
}

/**
 * #198: reorder members of a tier group by ticket type id list (1-based).
 * Validates the set matches the group and renumbers atomically.
 */

export async function reorderTicketTierGroup(input: {
  eventId: string;
  tierGroup: string;
  orderedTicketTypeIds: string[];
}) {
  try {
    await requireEventPermission('event:manage', { eventId: input.eventId });
    const tierGroup = normalizeTierGroup(input.tierGroup);
    if (!tierGroup) return { error: 'Tier group is required' };
    if (
      !Array.isArray(input.orderedTicketTypeIds) ||
      input.orderedTicketTypeIds.length === 0
    ) {
      return { error: 'Provide the ordered list of ticket types in this group' };
    }

    const members = await prisma.ticketType.findMany({
      where: { eventId: input.eventId, tierGroup },
      select: {
        id: true,
        tierGroup: true,
        tierOrder: true,
        tierProgressionRule: true,
      },
      orderBy: { tierOrder: 'asc' },
    });
    if (members.length === 0) {
      return { error: `No ticket types found in group "${tierGroup}"` };
    }

    const memberIds = new Set(members.map((m) => m.id));
    const ordered = input.orderedTicketTypeIds;
    if (ordered.length !== members.length || ordered.some((id) => !memberIds.has(id))) {
      return {
        error: 'Ordered list must include each ticket type in the group exactly once',
      };
    }

    const orders = assignTierOrdersByPosition(ordered);
    await prisma.$transaction(
      ordered.map((id) =>
        prisma.ticketType.update({
          where: { id },
          data: { tierOrder: orders.get(id)! },
        })
      )
    );

    await revalidateEventTickets(input.eventId);
    return { success: true as const };
  } catch (error) {
    log.error('Error reordering ticket tiers:', error);
    return { error: 'Failed to reorder ticket tiers' };
  }
}

export async function deleteTicketType(ticketTypeId: string) {
  try {
    await requireSiteAdmin();

    const ticketType = await prisma.ticketType.findUnique({
      where: { id: ticketTypeId },
      include: { registrations: true },
    });

    if (!ticketType) {
      return { error: 'Ticket type not found' };
    }

    if (ticketType.registrations.length > 0) {
      return {
        error: 'Cannot delete ticket type with existing registrations',
      };
    }

    await prisma.ticketType.delete({
      where: { id: ticketTypeId },
    });

    await revalidateEventTickets(ticketType.eventId);
    return { success: true };
  } catch (error) {
    log.error('Error deleting ticket type:', error);
    return { error: 'Failed to delete ticket type' };
  }
}
