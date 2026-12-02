'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { assertDiscountUsable, DiscountNotUsableError } from '@/lib/discount-usage';
import { prisma } from "@/lib/db";
import { syncGroupSeatStatus } from "@/lib/registrations/group-seat-state";
import { requireEventPermission, requireSiteAdmin } from "@/lib/event-permission";
import { revalidatePath } from "next/cache";
import type { Prisma, RegistrationStatus } from "@prisma/client";
import { getStripe } from "@/lib/stripe";
import { hasActiveInventoryReservation, cleanupExpiredPendingRegistrations, occupyingInventoryWhere, runInventoryTransaction, TicketInventoryError } from "@/app/(public)/events/[eventSlug]/register/inventory";
import { notifySlackRegistrationConfirmed } from "@/lib/integrations/slack-notifications";
import { notifyDiscordRegistrationConfirmed } from "@/lib/integrations/discord-notifications";
import { log, revalidateEventTickets } from "./_shared";
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';

export async function listRegistrations(
  eventId: string,
  options?: {
    search?: string;
    ticketTypeId?: string;
    status?: string;
  }
) {
  try {
    await requireEventPermission('event:manage', { eventId });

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
    log.error('Error listing registrations:', error);
    return { error: 'Failed to list registrations' };
  }
}

export async function cancelRegistration(registrationId: string) {
  try {
    const actorId = await requireSiteAdmin();

    const updated = await runInventoryTransaction(async (tx) => {
      const registration = await tx.registration.findUnique({ where: { id: registrationId } });
      if (!registration) return null;
      const cancelled = await tx.registration.update({
        where: { id: registrationId }, data: { status: 'CANCELLED' },
        include: { ticketType: true, discountCode: true },
      });
      const groupEvidence = await syncGroupSeatStatus(tx, registrationId, 'CANCELLED');
      await tx.auditLog.create({
        data: {
          actorType: 'HUMAN', actorId, action: 'registration.cancel',
          entityType: 'Registration', entityId: registrationId,
          diff: {
            previousStatus: registration.status, status: 'CANCELLED',
            eventId: registration.eventId, ticketTypeId: registration.ticketTypeId,
            ...groupEvidence,
          } as Prisma.InputJsonValue,
        },
      });
      return cancelled;
    });
    if (!updated) return { error: 'Registration not found' };

    await revalidateEventTickets(updated.eventId);
    invalidatePublicTicketRemainingCounts();
    return { data: updated };
  } catch (error) {
    log.error('Error cancelling registration:', error);
    return { error: 'Failed to cancel registration' };
  }
}

export async function markInvoicePaid(invoiceId: string, eventId: string) {
  try {
    await requireEventPermission('event:manage', { eventId });
    const result = await runInventoryTransaction(async (tx) => {
      const invoice = await tx.ticketInvoice.findFirst({
        where: { id: invoiceId, ticketOrder: { eventId } },
        include: {
          ticketOrder: {
            include: {
              event: { select: { slug: true, totalCapacity: true } },
              registrations: { include: { ticketType: true, groupSeat: { select: { revokedAt: true } } } },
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
      const registrations = invoice.ticketOrder.registrations, orderIds = registrations.map(row => row.id);
      for (const registration of registrations) {
        if (registration.groupSeat?.revokedAt) throw new Error('An invoice seat has been revoked');
        const reservationExpired =
          registration.status === 'CANCELLED' ||
          (registration.status === 'PENDING' && !hasActiveInventoryReservation(registration, now));
        if (reservationExpired) {
          await assertDiscountUsable(tx, { eventId, discountCodeId: registration.discountCodeId, now });
        }
        // Read occupancy even for active holds so expiry races cause serializable retries.
        const [ticketOccupied, eventOccupied] = await Promise.all([
          tx.registration.count({ where: { ...occupyingInventoryWhere({ ticketTypeId: registration.ticketTypeId }, now), id: { notIn: orderIds } } }),
          invoice.ticketOrder.event.totalCapacity == null ? Promise.resolve(0) : tx.registration.count({ where: { ...occupyingInventoryWhere({ eventId }, now), id: { notIn: orderIds } } }),
        ]);
        const ticketSoldOut = ticketOccupied + registrations.filter(row => row.ticketTypeId === registration.ticketTypeId).length > registration.ticketType.quantity;
        if (ticketSoldOut || (invoice.ticketOrder.event.totalCapacity != null && eventOccupied + registrations.length > invoice.ticketOrder.event.totalCapacity)) {
          await tx.registration.updateMany({ where: { ticketOrderId: invoice.ticketOrderId }, data: { status: 'CANCELLED', inventoryExpiresAt: null } });
          await tx.groupOrder.updateMany({ where: { ticketOrderId: invoice.ticketOrderId }, data: { status: 'CANCELLED' } });
          return { alreadyPaid: false, error: ticketSoldOut ? `"${registration.ticketType.name}" is sold out` : 'This event has reached its total capacity' };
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
    if (!result.alreadyPaid) invalidatePublicTicketRemainingCounts();
    if ('error' in result) return { error: result.error };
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
    if (error instanceof TicketInventoryError || error instanceof DiscountNotUsableError) return { error: error.message };
    return { error: error instanceof Error ? error.message : 'Failed to mark invoice paid' };
  }
}

export async function sendInvoiceWithStripe(invoiceId: string, eventId: string) {
  try {
    await requireEventPermission('event:manage', { eventId });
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
    log.error('Stripe invoice error:', error instanceof Error ? error.message : 'unknown');
    return { error: 'Failed to create Stripe invoice' };
  }
}

export type BulkRefundItemResult =
  | {
      registrationId: string;
      ok: true;
      refundId: string;
      previousStatus: RegistrationStatus;
      amountCents?: number;
    }
  | {
      registrationId: string;
      ok: false;
      error: string;
      /** Present when Stripe refund succeeded but local status/audit did not. */
      refundId?: string;
      /** Stripe money moved; DB row(s) not committed — must reconcile manually. */
      unrecorded?: true;
    };

/**
 * Cap per server-action call. Each item is a sequential Stripe refund plus a
 * DB transaction; serverless functions have a hard wall-clock limit, so larger
 * admin selections must be split into multiple confirmed batches.
 * Not exported: "use server" files may only export async functions.
 */

const BULK_REFUND_MAX_BATCH = 20;

/**
 * Resolve the per-seat refund amount in cents, or null when unknown.
 * Preference: immutable paidAmountCents (single-ticket Checkout, includes tax)
 * → group order unitPriceCents (pre-tax seat price stamped on GroupOrder).
 * Shared PaymentIntents without a reliable per-seat amount must be refused.
 */

function resolveRefundAmountCents(registration: {
  paidAmountCents: number | null;
  groupSeat: {
    groupOrder: { unitPriceCents: number } | null;
  } | null;
}): number | null {
  if (
    typeof registration.paidAmountCents === 'number' &&
    Number.isInteger(registration.paidAmountCents) &&
    registration.paidAmountCents > 0
  ) {
    return registration.paidAmountCents;
  }
  const unit = registration.groupSeat?.groupOrder?.unitPriceCents;
  if (typeof unit === 'number' && Number.isInteger(unit) && unit > 0) {
    return unit;
  }
  return null;
}

/**
 * Proactively defend against chargebacks by refunding selected registrations. Look up the
 * PaymentIntent in Registration.stripePaymentId, written by the checkout.session.completed webhook.
 * Allow independent failures so one failed refund does not stop the batch.
 *
 * Supply an explicit amount when known. Group seats share a PaymentIntent, so refuse shared-PI
 * seats without a reliable per-seat amount for manual handling instead of refunding sibling tickets.
 * A unique-PI seat with an unknown amount still receives a full refund.
 */

export async function bulkRefundRegistrations(input: {
  eventId: string;
  registrationIds: string[];
  reason: string;
}): Promise<
  | { data: { results: BulkRefundItemResult[] } }
  | { error: string }
> {
  try {
    const actorId = await requireEventPermission('event:manage', { eventId: input.eventId });
    const reason = input.reason.trim();
    if (!reason || reason.length > 500) {
      return { error: 'Provide a refund reason (1–500 characters)' };
    }
    const registrationIds = [
      ...new Set(
        (input.registrationIds ?? [])
          .map((id) => id.trim())
          .filter(Boolean)
      ),
    ];
    if (registrationIds.length === 0) {
      return { error: 'Select at least one registration' };
    }
    // Serverless wall-clock: sequential Stripe + DB per seat. Cap hard so an
    // admin "select all" cannot burn the function mid-batch after money moved.
    if (registrationIds.length > BULK_REFUND_MAX_BATCH) {
      return {
        error: `Refund at most ${BULK_REFUND_MAX_BATCH} registrations at a time (serverless time budget). Run additional batches for the rest.`,
      };
    }

    const event = await prisma.event.findUnique({
      where: { id: input.eventId },
      select: { id: true, slug: true },
    });
    if (!event) {
      return { error: 'Event not found' };
    }

    const registrations = await prisma.registration.findMany({
      where: {
        id: { in: registrationIds },
        eventId: input.eventId,
      },
      select: {
        id: true,
        status: true,
        stripePaymentId: true,
        paidAmountCents: true,
        email: true,
        groupSeat: {
          select: {
            groupOrder: {
              select: { unitPriceCents: true },
            },
          },
        },
      },
    });
    const byId = new Map(registrations.map((r) => [r.id, r]));

    // Detect PaymentIntents shared across multiple live registrations (group
    // seats). Used to refuse amount-less refunds that would wipe siblings.
    const paymentIds = [
      ...new Set(
        registrations
          .map((r) => r.stripePaymentId)
          .filter((id): id is string => Boolean(id))
      ),
    ];
    const siblingRows =
      paymentIds.length === 0
        ? []
        : await prisma.registration.findMany({
            where: {
              stripePaymentId: { in: paymentIds },
              status: { not: 'CANCELLED' },
            },
            select: { id: true, stripePaymentId: true },
          });
    const liveIdsByPaymentId = new Map<string, Set<string>>();
    for (const row of siblingRows) {
      if (!row.stripePaymentId) continue;
      let set = liveIdsByPaymentId.get(row.stripePaymentId);
      if (!set) {
        set = new Set();
        liveIdsByPaymentId.set(row.stripePaymentId, set);
      }
      set.add(row.id);
    }

    let stripe: ReturnType<typeof getStripe>;
    try {
      stripe = getStripe();
    } catch {
      return { error: 'Stripe is not configured' };
    }

    const results: BulkRefundItemResult[] = [];

    for (const registrationId of registrationIds) {
      const registration = byId.get(registrationId);
      if (!registration) {
        results.push({
          registrationId,
          ok: false,
          error: 'Registration not found for this event',
        });
        continue;
      }
      if (
        registration.status !== 'CONFIRMED' &&
        registration.status !== 'CHECKED_IN'
      ) {
        results.push({
          registrationId,
          ok: false,
          error: `Cannot refund registration in ${registration.status} status`,
        });
        continue;
      }
      if (!registration.stripePaymentId) {
        results.push({
          registrationId,
          ok: false,
          error: 'No Stripe payment intent on this registration',
        });
        continue;
      }

      const amountCents = resolveRefundAmountCents(registration);
      const liveOnPi =
        liveIdsByPaymentId.get(registration.stripePaymentId) ??
        new Set([registration.id]);
      const sharesPaymentIntent = liveOnPi.size > 1;

      // Shared PI without a reliable per-seat amount: refuse. Stripe's default
      // (no `amount`) refunds the entire remaining balance on the PI.
      if (sharesPaymentIntent && amountCents == null) {
        results.push({
          registrationId,
          ok: false,
          error:
            'Shared PaymentIntent with no reliable per-seat amount — refund this seat manually in Stripe (group/order total is shared across tickets)',
        });
        continue;
      }

      try {
        const refundParams: {
          payment_intent: string;
          reason: 'requested_by_customer';
          metadata: Record<string, string>;
          amount?: number;
        } = {
          payment_intent: registration.stripePaymentId,
          reason: 'requested_by_customer',
          metadata: {
            registrationId: registration.id,
            eventId: input.eventId,
            organizerReason: reason.slice(0, 450),
          },
        };
        // Always pass amount when known — never risk a full-PI refund when
        // we have a seat price. Unique-PI + unknown amount still full-refunds.
        if (amountCents != null) {
          refundParams.amount = amountCents;
        }

        const refund = await stripe.refunds.create(refundParams, {
          idempotencyKey: `conference-os-refund-${registration.id}`,
        });

        const previousStatus = registration.status;

        // Stripe is the money fact. DB writes are separate: never report a
        // successful money movement as a plain failure if only DB fails.
        // AuditLog first (most-durable trail), then status — one transaction.
        try {
          await prisma.$transaction(async (tx) => {
            await tx.auditLog.create({
              data: {
                actorType: 'HUMAN',
                actorId,
                action: 'registration.refund',
                entityType: 'Registration',
                entityId: registration.id,
                diff: {
                  previousStatus,
                  status: 'CANCELLED',
                  eventId: input.eventId,
                  stripePaymentId: registration.stripePaymentId,
                  stripeRefundId: refund.id,
                  amountCents: amountCents ?? null,
                  reason,
                },
              },
            });
            await tx.registration.update({
              where: { id: registration.id },
              data: { status: 'CANCELLED' },
            });
          });

          // Seat is cancelled locally — drop it from the live-PI set so a later
          // item in this batch sees an accurate sibling count.
          liveOnPi.delete(registration.id);
          invalidatePublicTicketRemainingCounts();

          results.push({
            registrationId: registration.id,
            ok: true,
            refundId: refund.id,
            previousStatus,
            ...(amountCents != null ? { amountCents } : {}),
          });
        } catch (dbError) {
          const dbMessage =
            dbError instanceof Error ? dbError.message : 'database write failed';
          results.push({
            registrationId: registration.id,
            ok: false,
            unrecorded: true,
            refundId: refund.id,
            error: `REFUNDED-BUT-UNRECORDED: Stripe refund ${refund.id} succeeded but local status/audit write failed (${dbMessage}). Reconcile manually — money already moved.`,
          });
        }
      } catch (itemError) {
        const message =
          itemError instanceof Error
            ? itemError.message
            : 'Stripe refund failed';
        results.push({
          registrationId,
          ok: false,
          error: message,
        });
      }
    }

    if (event.slug) {
      revalidatePath(`/organizer/events/${event.slug}/tickets`);
      revalidatePath(`/organizer/events/${event.slug}/registrations`);
    }

    return { data: { results } };
  } catch (error) {
    log.error('Bulk refund error:', error instanceof Error ? error.message : 'unknown');
    return { error: 'Failed to process refunds' };
  }
}
