'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { DiscountNotUsableError } from '@/lib/discount-usage';
import { prisma } from "@/lib/db";
import { syncGroupSeatStatus } from "@/lib/registrations/group-seat-state";
import { requireEventPermission, requireSiteAdmin } from "@/lib/event-permission";
import { revalidatePath } from "next/cache";
import type { Prisma, RegistrationStatus } from "@prisma/client";
import { getStripe } from "@/lib/stripe";
import { occupyingInventoryWhere, hasActiveInventoryReservation, cleanupExpiredPendingRegistrations, runInventoryTransaction, TicketInventoryError } from "@/app/(public)/events/[eventSlug]/register/inventory";
import { notifySlackRegistrationConfirmed } from "@/lib/integrations/slack-notifications";
import { notifyDiscordRegistrationConfirmed } from "@/lib/integrations/discord-notifications";
import { log, revalidateEventTickets } from "./_shared";
import { markInvoicePaidInTransaction, voidStripeInvoiceForOrder, assertInvoiceCancellationReady, StripeInvoiceCancellationError } from '@/lib/payments/ticket-invoice';
import { invoiceDueDateHoldsEnabled, confirmedInvoiceDueAt } from '@/lib/ticketing/invoice-due-holds';
import { STRIPE_INVOICE_OPEN_HOLD_UNTIL } from '@/lib/ticketing/inventory-policy';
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
    const before = await prisma.registration.findUnique({ where: { id: registrationId }, select: { ticketOrderId: true } });
    const voidedId = before?.ticketOrderId ? await voidStripeInvoiceForOrder(before.ticketOrderId) : null;

    const updated = await runInventoryTransaction(async (tx) => {
      const registration = await tx.registration.findUnique({ where: { id: registrationId } });
      if (!registration) return null;
      if (registration.ticketOrderId) await assertInvoiceCancellationReady(tx, registration.ticketOrderId, voidedId);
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
    if (error instanceof StripeInvoiceCancellationError) return { error: error.message };
    log.error('Error cancelling registration:', error);
    return { error: 'Failed to cancel registration' };
  }
}

export async function markInvoicePaid(invoiceId: string, eventId: string) {
  try {
    await requireEventPermission('event:manage', { eventId });
    const result = await runInventoryTransaction(async (tx) => {
      return markInvoicePaidInTransaction(tx, invoiceId, eventId);
    });
    if (!result.alreadyPaid) invalidatePublicTicketRemainingCounts();
    if ('error' in result) return { error: result.error };
    if ('rejected' in result) return { error: 'Invoice seats are no longer pending' };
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
    const dueHolds = invoiceDueDateHoldsEnabled();
    const readEligibleInvoice = async (tx: Prisma.TransactionClient) => {
      const invoice = await tx.ticketInvoice.findFirst({
        where: { id: invoiceId, status: 'OUTSTANDING', ticketOrder: { eventId, paymentStatus: 'PENDING' } },
        include: { ticketOrder: { include: { registrations: { include: { ticketType: true } }, event: { select: { name: true, slug: true, totalCapacity: true } } } } },
      });
      if (!invoice) return null;
      if (!invoice.ticketOrder.registrations.length || invoice.ticketOrder.registrations.some(row => row.status !== 'PENDING' || (!invoice.ticketOrder.stripeInvoiceId && !hasActiveInventoryReservation(row)))) return 'expired';
      const rows = invoice.ticketOrder.registrations, now = new Date();
      if (dueHolds && invoice.ticketOrder.stripeInvoiceId && rows.some(row => row.inventoryExpiresAt && row.inventoryExpiresAt <= now)) return 'expired';
      // Occupancy reads create the reverse SSI dependency when another payment wins at expiry.
      for (const row of rows) {
        const where = { ...occupyingInventoryWhere({ ticketTypeId: row.ticketTypeId }, now), id: { notIn: rows.map(r => r.id) } };
        if (await tx.registration.count({ where }) + rows.filter(r => r.ticketTypeId === row.ticketTypeId).length > row.ticketType.quantity) return 'capacity';
      }
      const capacity = invoice.ticketOrder.event.totalCapacity;
      if (capacity != null && await tx.registration.count({ where: { ...occupyingInventoryWhere({ eventId }, now), id: { notIn: rows.map(r => r.id) } } }) + rows.length > capacity) return 'capacity';
      return invoice;
    };
    const localInvoice = await readEligibleInvoice(prisma);
    if (!localInvoice) return { error: 'Outstanding invoice not found' };
    if (localInvoice === 'capacity') return { error: 'The invoice seats are no longer available.' };
    if (localInvoice === 'expired') return { error: 'The invoice seat hold has expired. Create a new order before sending a Stripe invoice.' };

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
        auto_advance: false,
        days_until_due: 30,
        description: `${localInvoice.ticketOrder.event.name} registration`,
        metadata: { ticketInvoiceId: localInvoice.id, ticketOrderId: localInvoice.ticketOrderId, eventId },
      }, { idempotencyKey: `conference-os-invoice-${localInvoice.id}` });
      stripeInvoiceId = created.id;

    }

    let stripeInvoice = await stripe.invoices.retrieve(stripeInvoiceId);
    if (stripeInvoice.status === 'draft' && stripeInvoice.lines.data.length === 0) {
      await stripe.invoiceItems.create({
        customer: customer.id,
        invoice: stripeInvoiceId,
        amount: localInvoice.amountCents,
        currency: localInvoice.currency,
        description: `${localInvoice.ticketOrder.event.name} registration (${localInvoice.number})`,
      }, { idempotencyKey: `conference-os-invoice-item-${localInvoice.id}` });
    }
    if (!localInvoice.ticketOrder.stripeInvoiceId && stripeInvoice.status === 'draft') {
      stripeInvoice = await stripe.invoices.retrieve(stripeInvoiceId);
      if (stripeInvoice.amount_due !== localInvoice.amountCents || stripeInvoice.currency !== localInvoice.currency) return { error: 'Failed to create Stripe invoice' };
    }
    const bind = () => runInventoryTransaction(async tx => {
      const current = await readEligibleInvoice(tx);
      if (!current || typeof current === 'string') return current ?? 'unavailable';
      if (current.ticketOrder.stripeInvoiceId && current.ticketOrder.stripeInvoiceId !== stripeInvoiceId) return 'conflict';
      if (current.amountCents !== localInvoice.amountCents || current.currency !== localInvoice.currency) return 'conflict';
      if (!dueHolds && !current.ticketOrder.stripeInvoiceId && stripeInvoice.status !== 'draft') return 'conflict';
      const expected = { stripeInvoiceId: stripeInvoiceId!, invoiceId: current.id, orderId: current.ticketOrderId, eventId };
      if (dueHolds && (stripeInvoice.amount_due !== current.amountCents || stripeInvoice.currency !== current.currency)) return 'conflict';
      const expiresAt = dueHolds ? confirmedInvoiceDueAt(stripeInvoice, expected) : STRIPE_INVOICE_OPEN_HOLD_UNTIL;
      // A resend must never extend a previously issued finite hold.
      if (dueHolds && current.ticketOrder.stripeInvoiceId && current.ticketOrder.registrations.some(row =>
        row.inventoryExpiresAt && row.inventoryExpiresAt.getTime() !== STRIPE_INVOICE_OPEN_HOLD_UNTIL.getTime() && row.inventoryExpiresAt.getTime() !== expiresAt.getTime())) return 'conflict';
      await tx.ticketOrder.update({ where: { id: current.ticketOrderId }, data: { stripeInvoiceId, paymentMethod: 'STRIPE', ...(dueHolds ? { dueAt: expiresAt } : {}) } });
      await tx.registration.updateMany({ where: { ticketOrderId: current.ticketOrderId }, data: { inventoryExpiresAt: expiresAt } });
      if (dueHolds) {
        await tx.ticketInvoice.update({ where: { id: current.id }, data: { dueAt: expiresAt } });
        confirmedInvoiceDueAt(stripeInvoice, expected);
      }
      return 'bound';
    });
    const binding = dueHolds ? 'bound' : await bind();
    if (binding !== 'bound') {
      // A concurrent sender may have bound this shared draft; leave it alone.
      // With auto_advance: false, the draft cannot be paid or finalize itself.
      return { error: binding === 'expired' ? 'The invoice seat hold has expired. Create a new order before sending a Stripe invoice.' : 'Failed to create Stripe invoice' };
    }
    if (stripeInvoice.status === 'draft') {
      stripeInvoice = await stripe.invoices.retrieve(stripeInvoiceId);
      if (stripeInvoice.amount_due !== localInvoice.amountCents || stripeInvoice.currency !== localInvoice.currency) return { error: 'Failed to create Stripe invoice' };
    }
    if (stripeInvoice.status === 'draft') {
      stripeInvoice = await stripe.invoices.finalizeInvoice(
        stripeInvoiceId,
        {},
        { idempotencyKey: `conference-os-invoice-finalize-${localInvoice.id}` }
      );
    }
    if (dueHolds) confirmedInvoiceDueAt(stripeInvoice, { stripeInvoiceId, invoiceId: localInvoice.id, orderId: localInvoice.ticketOrderId, eventId });
    if (stripeInvoice.status === 'open') {
      if (stripeInvoice.amount_due !== localInvoice.amountCents || stripeInvoice.currency !== localInvoice.currency) return { error: 'Failed to create Stripe invoice' };
      stripeInvoice = await stripe.invoices.sendInvoice(
        stripeInvoiceId,
        {},
        { idempotencyKey: `conference-os-invoice-send-${localInvoice.id}` }
      );
    }
    if (dueHolds && await bind() !== 'bound') return { error: 'Failed to create Stripe invoice' };
    revalidatePath(`/organizer/events/${localInvoice.ticketOrder.event.slug}/tickets`);
    return { data: { stripeInvoiceId, hostedInvoiceUrl: stripeInvoice.hosted_invoice_url } };
  } catch {
    log.error('Stripe invoice operation failed');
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
    registration.paidAmountCents >= 0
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
      if (amountCents === 0) {
        results.push({ registrationId, ok: false, error: 'No paid amount to refund on this registration' });
        continue;
      }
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
