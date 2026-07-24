'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import type { Prisma, RegistrationQuestionType, RegistrationStatus } from '@prisma/client';
import { getStripe } from '@/lib/stripe';
import {
  cleanupExpiredPendingRegistrations,
  getTicketInventoryCounts,
  occupyingInventoryWhere,
  runInventoryTransaction,
  TicketInventoryError,
} from '@/app/(public)/events/[eventSlug]/register/inventory';
import { notifySlackRegistrationConfirmed } from '@/lib/integrations/slack-notifications';
import { notifyDiscordRegistrationConfirmed } from '@/lib/integrations/discord-notifications';
import {
  isTicketRoleKind,
  resolveTicketRoleFields,
  type TicketRoleKind,
} from '@/lib/ticket-role';
import {
  assignTierOrdersByPosition,
  normalizeTierGroup,
  validateLadderMembership,
  type TierProgressionRule,
} from '@/lib/ticket-tiers';

/** Revalidate organizer tickets UI by slug (not eventId cuid). See #301. */
async function revalidateEventTickets(eventId: string) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });
  if (event?.slug) {
    revalidatePath(`/organizer/events/${event.slug}/tickets`);
  }
}

interface CreateTicketTypeInput {
  eventId: string;
  name: string;
  description?: string;
  price: number;
  quantity: number;
  isVirtual: boolean;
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

interface CreateDiscountCodeInput {
  eventId: string;
  code: string;
  discountPercent?: number;
  discountAmount?: number;
  maxUses?: number;
  expiresAt?: Date;
}

interface SaveRegistrationQuestionInput {
  id?: string;
  eventId: string;
  label: string;
  helpText?: string;
  type: RegistrationQuestionType;
  options?: string[];
  required: boolean;
  active?: boolean;
  displayOrder: number;
  ticketTypeIds?: string[];
  conditionalQuestionId?: string;
  conditionalEquals?: string;
}

export async function saveRegistrationQuestion(input: SaveRegistrationQuestionInput) {
  try {
    await requireAdmin();
    const label = input.label.trim();
    if (!label || label.length > 200) return { error: 'Question label must be 1–200 characters' };
    if (!Number.isInteger(input.displayOrder) || input.displayOrder < 0) {
      return { error: 'Display order must be zero or greater' };
    }
    const options = (input.options ?? []).map((option) => option.trim()).filter(Boolean);
    if (options.length > 50 || options.some((option) => option.length > 200)) {
      return { error: 'Questions support up to 50 options of 200 characters each' };
    }
    if ((input.helpText?.trim().length ?? 0) > 1_000) return { error: 'Help text is too long' };
    if ((input.conditionalEquals?.trim().length ?? 0) > 200) return { error: 'Conditional value is too long' };
    if (['SELECT', 'MULTISELECT'].includes(input.type) && options.length < 2) {
      return { error: 'Select questions require at least two options' };
    }
    const ticketTypeIds = [...new Set(input.ticketTypeIds ?? [])];
    const validTicketCount = await prisma.ticketType.count({
      where: { eventId: input.eventId, id: { in: ticketTypeIds } },
    });
    if (validTicketCount !== ticketTypeIds.length) return { error: 'Invalid ticket targeting' };
    if (input.conditionalQuestionId) {
      if (input.conditionalQuestionId === input.id) return { error: 'A question cannot depend on itself' };
      const parent = await prisma.registrationQuestion.findFirst({
        where: { id: input.conditionalQuestionId, eventId: input.eventId, active: true },
        select: { id: true, conditionalQuestionId: true },
      });
      if (!parent || !input.conditionalEquals?.trim()) {
        return { error: 'Choose a valid condition question and value' };
      }
      if (input.id) {
        const visited = new Set([input.id]);
        let ancestorId: string | null = parent.id;
        while (ancestorId) {
          if (visited.has(ancestorId)) return { error: 'Question conditions cannot form a cycle' };
          visited.add(ancestorId);
          const ancestor: { conditionalQuestionId: string | null } | null =
            await prisma.registrationQuestion.findFirst({
              where: { id: ancestorId, eventId: input.eventId },
              select: { conditionalQuestionId: true },
            });
          ancestorId = ancestor?.conditionalQuestionId ?? null;
        }
      }
    }
    const data = {
      eventId: input.eventId,
      label,
      helpText: input.helpText?.trim() || null,
      type: input.type,
      options,
      required: input.required,
      active: input.active ?? true,
      displayOrder: input.displayOrder,
      ticketTypeIds,
      conditionalQuestionId: input.conditionalQuestionId || null,
      conditionalEquals: input.conditionalEquals?.trim() || null,
    };
    const question = input.id
      ? await prisma.registrationQuestion.updateMany({
          where: { id: input.id, eventId: input.eventId },
          data,
        }).then(async (result) => result.count === 1
          ? prisma.registrationQuestion.findUnique({ where: { id: input.id! } })
          : null)
      : await prisma.registrationQuestion.create({ data });
    if (!question) return { error: 'Question not found' };
    return { data: question };
  } catch (error) {
    console.error('Error saving registration question:', error instanceof Error ? error.message : 'unknown');
    return { error: 'Failed to save registration question' };
  }
}

export async function archiveRegistrationQuestion(id: string, eventId: string) {
  try {
    await requireAdmin();
    const result = await prisma.registrationQuestion.updateMany({
      where: { id, eventId },
      data: { active: false },
    });
    if (result.count !== 1) return { error: 'Question not found' };
    return { success: true };
  } catch (error) {
    console.error('Error archiving registration question:', error instanceof Error ? error.message : 'unknown');
    return { error: 'Failed to archive registration question' };
  }
}

export async function createTicketType(input: CreateTicketTypeInput) {
  try {
    await requireAdmin();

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
    console.error('Error creating ticket type:', error);
    return { error: 'Failed to create ticket type' };
  }
}

export async function updateTicketType(input: UpdateTicketTypeInput) {
  try {
    await requireAdmin();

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
    console.error('Error updating ticket type:', error);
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
    await requireAdmin();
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
    console.error('Error reordering ticket tiers:', error);
    return { error: 'Failed to reorder ticket tiers' };
  }
}

export async function deleteTicketType(ticketTypeId: string) {
  try {
    await requireAdmin();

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
    console.error('Error deleting ticket type:', error);
    return { error: 'Failed to delete ticket type' };
  }
}

export async function createDiscountCode(input: CreateDiscountCodeInput) {
  try {
    const actorId = await requireAdmin();

    if (!input.code || input.code.trim().length === 0) {
      return { error: 'Discount code is required' };
    }

    if (
      input.discountPercent === undefined &&
      input.discountAmount === undefined
    ) {
      return { error: 'Either discount percent or amount is required' };
    }

    if (
      input.discountPercent !== undefined &&
      input.discountAmount !== undefined
    ) {
      return { error: 'Cannot specify both discount percent and amount' };
    }

    if (input.discountPercent !== undefined) {
      if (input.discountPercent < 0 || input.discountPercent > 100) {
        return { error: 'Discount percent must be between 0 and 100' };
      }
    }

    if (input.discountAmount !== undefined && input.discountAmount < 0) {
      return { error: 'Discount amount cannot be negative' };
    }

    const existingCode = await prisma.discountCode.findUnique({
      where: {
        code: input.code.toUpperCase(),
      },
    });

    if (existingCode) {
      return { error: 'Discount code already exists for this event' };
    }

    const discountCode = await prisma.discountCode.create({
      data: {
        eventId: input.eventId,
        code: input.code.toUpperCase(),
        discountPercent: input.discountPercent,
        discountAmount: input.discountAmount,
        maxUses: input.maxUses,
        expiresAt: input.expiresAt,
      },
    });

    await prisma.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId,
        action: 'discount_code.create',
        entityType: 'DiscountCode',
        entityId: discountCode.id,
        diff: {
          eventId: discountCode.eventId,
          code: discountCode.code,
          discountPercent: discountCode.discountPercent,
          discountAmount: discountCode.discountAmount,
          maxUses: discountCode.maxUses,
          expiresAt: discountCode.expiresAt?.toISOString() ?? null,
        },
      },
    });

    await revalidateEventTickets(input.eventId);
    return { data: discountCode };
  } catch (error) {
    console.error('Error creating discount code:', error);
    return { error: 'Failed to create discount code' };
  }
}

export async function deleteDiscountCode(discountCodeId: string) {
  try {
    const actorId = await requireAdmin();

    const discountCode = await prisma.discountCode.findUnique({
      where: { id: discountCodeId },
    });

    if (!discountCode) {
      return { error: 'Discount code not found' };
    }

    await prisma.discountCode.delete({
      where: { id: discountCodeId },
    });

    await prisma.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId,
        action: 'discount_code.delete',
        entityType: 'DiscountCode',
        entityId: discountCodeId,
        diff: {
          eventId: discountCode.eventId,
          code: discountCode.code,
          discountPercent: discountCode.discountPercent,
          discountAmount: discountCode.discountAmount,
          maxUses: discountCode.maxUses,
          uses: discountCode.uses,
        },
      },
    });

    await revalidateEventTickets(discountCode.eventId);
    return { success: true };
  } catch (error) {
    console.error('Error deleting discount code:', error);
    return { error: 'Failed to delete discount code' };
  }
}

export async function listRegistrations(
  eventId: string,
  options?: {
    search?: string;
    ticketTypeId?: string;
    status?: string;
  }
) {
  try {
    await requireAdmin();

    await cleanupExpiredPendingRegistrations({ eventId });

    const where: Prisma.RegistrationWhereInput = { event: { id: eventId } };

    if (options?.search) {
      where.OR = [
        { firstName: { contains: options.search, mode: 'insensitive' } },
        { lastName: { contains: options.search, mode: 'insensitive' } },
        { email: { contains: options.search, mode: 'insensitive' } },
      ];
    }

    if (options?.ticketTypeId) {
      where.ticketTypeId = options.ticketTypeId;
    }

    if (options?.status) {
      where.status = options.status as RegistrationStatus;
    }

    const registrations = await prisma.registration.findMany({
      where,
      include: {
        ticketType: true,
        discountCode: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    return { data: registrations };
  } catch (error) {
    console.error('Error listing registrations:', error);
    return { error: 'Failed to list registrations' };
  }
}

export async function cancelRegistration(registrationId: string) {
  try {
    const actorId = await requireAdmin();

    const registration = await prisma.registration.findUnique({
      where: { id: registrationId },
    });

    if (!registration) {
      return { error: 'Registration not found' };
    }

    const updated = await prisma.registration.update({
      where: { id: registrationId },
      data: {
        status: 'CANCELLED',
      },
      include: {
        ticketType: true,
        discountCode: true,
      },
    });

    await prisma.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId,
        action: 'registration.cancel',
        entityType: 'Registration',
        entityId: registrationId,
        diff: {
          previousStatus: registration.status,
          status: 'CANCELLED',
          eventId: registration.eventId,
          ticketTypeId: registration.ticketTypeId,
        },
      },
    });

    await revalidateEventTickets(registration.eventId);
    return { data: updated };
  } catch (error) {
    console.error('Error cancelling registration:', error);
    return { error: 'Failed to cancel registration' };
  }
}

export async function markInvoicePaid(invoiceId: string, eventId: string) {
  try {
    await requireAdmin();
    const result = await runInventoryTransaction(async (tx) => {
      const invoice = await tx.ticketInvoice.findFirst({
        where: { id: invoiceId, ticketOrder: { eventId } },
        include: {
          ticketOrder: {
            include: {
              event: { select: { slug: true, totalCapacity: true } },
              registrations: { include: { ticketType: true } },
            },
          },
        },
      });
      if (!invoice) throw new Error('Invoice not found');
      if (invoice.status === 'PAID') {
        return {
          slug: invoice.ticketOrder.event.slug,
          eventId,
          ticketOrderId: invoice.ticketOrderId,
          registrationCount: invoice.ticketOrder.registrations.length,
          alreadyPaid: true,
        };
      }
      if (invoice.status === 'VOID') throw new Error('Voided invoices cannot be paid');

      const now = new Date();
      for (const registration of invoice.ticketOrder.registrations) {
        const reservationExpired =
          registration.status === 'CANCELLED' ||
          (registration.inventoryExpiresAt != null && registration.inventoryExpiresAt <= now);
        if (reservationExpired) {
          const [ticketOccupied, eventOccupied] = await Promise.all([
            tx.registration.count({
              where: {
                ...occupyingInventoryWhere({ ticketTypeId: registration.ticketTypeId }, now),
                id: { not: registration.id },
              },
            }),
            invoice.ticketOrder.event.totalCapacity == null
              ? Promise.resolve(0)
              : tx.registration.count({
                  where: {
                    ...occupyingInventoryWhere({ eventId }, now),
                    id: { not: registration.id },
                  },
                }),
          ]);
          if (ticketOccupied >= registration.ticketType.quantity) {
            throw new TicketInventoryError('TICKET_SOLD_OUT', `"${registration.ticketType.name}" is sold out`);
          }
          if (
            invoice.ticketOrder.event.totalCapacity != null &&
            eventOccupied >= invoice.ticketOrder.event.totalCapacity
          ) {
            throw new TicketInventoryError('EVENT_SOLD_OUT', 'This event has reached its total capacity');
          }
        }
        await tx.registration.update({
          where: { id: registration.id },
          data: { status: 'CONFIRMED', inventoryExpiresAt: null },
        });
      }
      await tx.ticketInvoice.update({
        where: { id: invoice.id },
        data: { status: 'PAID', paidAt: now },
      });
      await tx.ticketOrder.update({
        where: { id: invoice.ticketOrderId },
        data: { paymentStatus: 'PAID', paidAt: now },
      });
      await tx.groupOrder.updateMany({
        where: { ticketOrderId: invoice.ticketOrderId },
        data: { paymentStatus: 'PAID', status: 'ACTIVE', paidAt: now },
      });
      await tx.registration.updateMany({
        where: { ticketOrderId: invoice.ticketOrderId, groupSeat: { isNot: null } },
        data: { status: 'GROUP_RESERVED' },
      });
      return {
        slug: invoice.ticketOrder.event.slug,
        eventId,
        ticketOrderId: invoice.ticketOrderId,
        registrationCount: invoice.ticketOrder.registrations.length,
        alreadyPaid: false,
      };
    });
    if (!result.alreadyPaid && result.registrationCount > 0) {
      await notifySlackRegistrationConfirmed({
        eventId: result.eventId,
        sourceKey: `ticket-order:${result.ticketOrderId}`,
        registrationCount: result.registrationCount,
      });
      await notifyDiscordRegistrationConfirmed({
        eventId: result.eventId,
        sourceKey: `ticket-order:${result.ticketOrderId}`,
        registrationCount: result.registrationCount,
      });
    }
    revalidatePath(`/organizer/events/${result.slug}/tickets`);
    return { data: result };
  } catch (error) {
    if (error instanceof TicketInventoryError) return { error: error.message };
    return { error: error instanceof Error ? error.message : 'Failed to mark invoice paid' };
  }
}

export async function sendInvoiceWithStripe(invoiceId: string, eventId: string) {
  try {
    await requireAdmin();
    if (!process.env.STRIPE_SECRET_KEY) return { error: 'Stripe is not configured' };
    const localInvoice = await prisma.ticketInvoice.findFirst({
      where: { id: invoiceId, status: 'OUTSTANDING', ticketOrder: { eventId } },
      include: { ticketOrder: { include: { event: { select: { name: true, slug: true } } } } },
    });
    if (!localInvoice) return { error: 'Outstanding invoice not found' };

    const stripe = getStripe();
    const customer = await stripe.customers.create({
      email: localInvoice.ticketOrder.billingEmail,
      name: localInvoice.ticketOrder.billingCompany,
      address: { line1: localInvoice.ticketOrder.billingAddress.slice(0, 200) },
      metadata: { ticketOrderId: localInvoice.ticketOrderId, eventId },
    }, { idempotencyKey: `conference-os-invoice-customer-${localInvoice.ticketOrderId}` });

    let stripeInvoiceId = localInvoice.ticketOrder.stripeInvoiceId;
    if (!stripeInvoiceId) {
      const created = await stripe.invoices.create({
        customer: customer.id,
        collection_method: 'send_invoice',
        days_until_due: 30,
        description: `${localInvoice.ticketOrder.event.name} registration`,
        metadata: { ticketInvoiceId: localInvoice.id, ticketOrderId: localInvoice.ticketOrderId, eventId },
      }, { idempotencyKey: `conference-os-invoice-${localInvoice.id}` });
      stripeInvoiceId = created.id;
      await prisma.ticketOrder.update({
        where: { id: localInvoice.ticketOrderId },
        data: { stripeInvoiceId },
      });
    }

    let stripeInvoice = await stripe.invoices.retrieve(stripeInvoiceId);
    if (stripeInvoice.status === 'draft') {
      await stripe.invoiceItems.create({
        customer: customer.id,
        invoice: stripeInvoiceId,
        amount: localInvoice.amountCents,
        currency: localInvoice.currency,
        description: `${localInvoice.ticketOrder.event.name} registration (${localInvoice.number})`,
      }, { idempotencyKey: `conference-os-invoice-item-${localInvoice.id}` });
      stripeInvoice = await stripe.invoices.finalizeInvoice(
        stripeInvoiceId,
        {},
        { idempotencyKey: `conference-os-invoice-finalize-${localInvoice.id}` }
      );
    }
    if (stripeInvoice.status === 'open') {
      stripeInvoice = await stripe.invoices.sendInvoice(
        stripeInvoiceId,
        {},
        { idempotencyKey: `conference-os-invoice-send-${localInvoice.id}` }
      );
    }
    revalidatePath(`/organizer/events/${localInvoice.ticketOrder.event.slug}/tickets`);
    return { data: { stripeInvoiceId, hostedInvoiceUrl: stripeInvoice.hosted_invoice_url } };
  } catch (error) {
    console.error('Stripe invoice error:', error instanceof Error ? error.message : 'unknown');
    return { error: 'Failed to create Stripe invoice' };
  }
}
