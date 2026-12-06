/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Settle ticket invoices inside one serializable inventory transaction, whether the organizer
 * records payment or Stripe reports a paid hosted invoice. A Stripe-sent invoice holds its seats
 * until its Stripe due date plus settlement grace; every confirmation still recounts capacity.
 */

import type { Prisma, RegistrationStatus } from '@prisma/client';
import { assertDiscountUsable, DiscountNotUsableError } from '@/lib/discount-usage';
import {
  hasActiveInventoryReservation,
  occupyingInventoryWhere,
} from '@/app/(public)/events/[eventSlug]/register/inventory-core';
import { stripeInvoiceHoldExpiresAt } from '@/lib/ticketing/inventory-policy';

export const STRIPE_INVOICE_EVENT_TYPES = [
  'invoice.paid',
  'invoice.voided',
  'invoice.marked_uncollectible',
] as const;

const INVOICE_EVENT_TYPE_SET = new Set<string>(STRIPE_INVOICE_EVENT_TYPES);

export function isStripeInvoiceEventType(type: string): boolean {
  return INVOICE_EVENT_TYPE_SET.has(type);
}

export type TicketInvoicePayment = {
  stripeInvoiceId: string;
  paymentIntentId: string | null;
  amountPaidCents: number;
  currency: string;
  /** Stripe payments that captured money on this invoice; only one can be linked and refunded. */
  paidPaymentCount: number;
};

type StripeInvoiceLike = {
  id: string;
  amount_paid: number;
  currency: string;
  payments?: {
    data: Array<{
      status: string;
      payment: { type?: string; payment_intent?: string | { id: string } | null };
    }>;
  } | null;
};

/** Read the captured PaymentIntent from an invoice retrieved with `expand: ['payments']`. */
export function stripeInvoicePayment(invoice: StripeInvoiceLike): TicketInvoicePayment {
  const paid = invoice.payments?.data.filter((payment) => payment.status === 'paid') ?? [];
  const intent = paid.find((payment) => payment.payment.payment_intent)?.payment.payment_intent;
  return {
    stripeInvoiceId: invoice.id,
    paymentIntentId: typeof intent === 'string' ? intent : intent?.id ?? null,
    amountPaidCents: invoice.amount_paid,
    currency: invoice.currency,
    paidPaymentCount: paid.length,
  };
}

export type TicketInvoiceRejectReason =
  | 'already_cancelled'
  | 'inventory_reassigned'
  | 'discount_unavailable';

export type TicketInvoiceRejection = {
  reason: TicketInvoiceRejectReason;
  subject: { kind: 'REGISTRATION' | 'GROUP_ORDER'; id: string; eventId: string };
};

type SettlementSummary = {
  slug: string;
  eventId: string;
  ticketOrderId: string;
  registrationCount: number;
  alreadyPaid: boolean;
};

export type TicketInvoiceSettlement =
  | SettlementSummary
  | (SettlementSummary & {
      error: string;
      rejection?: TicketInvoiceRejection;
      /** Manual settlement refused because the invoice is linked to this Stripe invoice. */
      stripeInvoiceId?: string;
    });

const invoiceSettlementInclude = {
  ticketOrder: {
    include: {
      event: { select: { slug: true, totalCapacity: true } },
      groupOrder: { select: { id: true } },
      registrations: { include: { ticketType: true, groupSeat: { select: { revokedAt: true } } } },
    },
  },
} satisfies Prisma.TicketInvoiceInclude;

type SettlementInvoice = Prisma.TicketInvoiceGetPayload<{ include: typeof invoiceSettlementInclude }>;
type SettlementRegistration = SettlementInvoice['ticketOrder']['registrations'][number];

async function orderCapacityError(
  tx: Prisma.TransactionClient,
  invoice: SettlementInvoice,
  registration: SettlementRegistration,
  eventId: string,
  now: Date
): Promise<string | null> {
  const order = invoice.ticketOrder;
  const orderIds = order.registrations.map((row) => row.id);
  // Read occupancy even for active holds so expiry races cause serializable retries.
  const [ticketOccupied, eventOccupied] = await Promise.all([
    tx.registration.count({ where: { ...occupyingInventoryWhere({ ticketTypeId: registration.ticketTypeId }, now), id: { notIn: orderIds } } }),
    order.event.totalCapacity == null ? Promise.resolve(0) : tx.registration.count({ where: { ...occupyingInventoryWhere({ eventId }, now), id: { notIn: orderIds } } }),
  ]);
  const ticketSoldOut = ticketOccupied + order.registrations.filter((row) => row.ticketTypeId === registration.ticketTypeId).length > registration.ticketType.quantity;
  if (ticketSoldOut) return `"${registration.ticketType.name}" is sold out`;
  if (order.event.totalCapacity != null && eventOccupied + order.registrations.length > order.event.totalCapacity) {
    return 'This event has reached its total capacity';
  }
  return null;
}

function reservationExpired(registration: SettlementRegistration, invoice: SettlementInvoice, now: Date): boolean {
  return registration.status === 'CANCELLED' ||
    (registration.status === 'PENDING' && !hasActiveInventoryReservation({ ...registration, ticketOrder: invoice.ticketOrder }, now));
}

/** Seats sharing a code are checked together so their combined uses respect `maxUses`. */
async function lapsedDiscountError(
  tx: Prisma.TransactionClient,
  invoice: SettlementInvoice,
  eventId: string,
  now: Date
): Promise<DiscountNotUsableError | null> {
  const seatsByCode = new Map<string, number>();
  for (const registration of invoice.ticketOrder.registrations) {
    if (!registration.discountCodeId || !reservationExpired(registration, invoice, now)) continue;
    seatsByCode.set(registration.discountCodeId, (seatsByCode.get(registration.discountCodeId) ?? 0) + 1);
  }
  for (const [discountCodeId, seats] of seatsByCode) {
    try {
      await assertDiscountUsable(tx, { eventId, discountCodeId, seats, now });
    } catch (error) {
      if (error instanceof DiscountNotUsableError) return error;
      throw error;
    }
  }
  return null;
}

function rejectionSubject(invoice: SettlementInvoice, eventId: string): TicketInvoiceRejection['subject'] {
  const groupOrderId = invoice.ticketOrder.groupOrder?.id;
  return groupOrderId
    ? { kind: 'GROUP_ORDER', id: groupOrderId, eventId }
    : { kind: 'REGISTRATION', id: invoice.ticketOrder.registrations[0]?.id ?? invoice.ticketOrderId, eventId };
}

/**
 * Without `payment`, this records an organizer's manual settlement: a seat that cannot be
 * restored rolls back or cancels the order and leaves the invoice outstanding. With `payment`,
 * Stripe already holds the money, so an unavailable seat commits a rejection (seats cancelled,
 * invoice voided) that the caller must refund. Manual settlement of a Stripe-linked invoice is
 * refused unless the caller has confirmed with Stripe that it was never sent, because the
 * customer could still pay it there.
 */
export async function settleTicketInvoiceInTransaction(
  tx: Prisma.TransactionClient,
  input: {
    invoiceId: string;
    eventId?: string;
    now: Date;
    payment?: TicketInvoicePayment;
    allowUnsentStripeInvoice?: boolean;
  }
): Promise<TicketInvoiceSettlement> {
  const invoice = await tx.ticketInvoice.findFirst({
    where: { id: input.invoiceId, ...(input.eventId ? { ticketOrder: { eventId: input.eventId } } : {}) },
    include: invoiceSettlementInclude,
  });
  if (!invoice) throw new Error('Invoice not found');
  const { now, payment } = input;
  const order = invoice.ticketOrder;
  const eventId = input.eventId ?? order.eventId;
  const summary = {
    slug: order.event.slug,
    eventId,
    ticketOrderId: invoice.ticketOrderId,
    registrationCount: order.registrations.length,
  };
  if (invoice.status === 'PAID') return { ...summary, alreadyPaid: true };
  if (invoice.status === 'VOID') {
    if (!payment) throw new Error('Voided invoices cannot be paid');
    return {
      ...summary, alreadyPaid: false, error: 'Voided invoices cannot be paid',
      rejection: { reason: 'already_cancelled', subject: rejectionSubject(invoice, eventId) },
    };
  }
  if (!payment && order.stripeInvoiceId && !input.allowUnsentStripeInvoice) {
    return {
      ...summary, alreadyPaid: false, stripeInvoiceId: order.stripeInvoiceId,
      error: 'This invoice was sent through Stripe',
    };
  }

  const paymentIntentId = payment?.paymentIntentId ?? null;
  const paidAmountCents = paymentIntentId && !order.groupOrder && order.registrations.length === 1
    ? payment!.amountPaidCents
    : undefined;
  let rejection: { reason: TicketInvoiceRejectReason; error: string } | null = null;
  if (order.registrations.some((registration) => registration.groupSeat?.revokedAt)) {
    if (!payment) throw new Error('An invoice seat has been revoked');
    rejection = { reason: 'already_cancelled', error: 'An invoice seat has been revoked' };
  }
  if (!rejection) {
    const discountError = await lapsedDiscountError(tx, invoice, eventId, now);
    if (discountError) {
      if (!payment) throw discountError;
      rejection = { reason: 'discount_unavailable', error: discountError.message };
    }
  }
  for (const registration of rejection ? [] : order.registrations) {
    const capacityError = await orderCapacityError(tx, invoice, registration, eventId, now);
    if (capacityError) {
      if (!payment) {
        await tx.registration.updateMany({ where: { ticketOrderId: invoice.ticketOrderId }, data: { status: 'CANCELLED', inventoryExpiresAt: null } });
        await tx.groupOrder.updateMany({ where: { ticketOrderId: invoice.ticketOrderId }, data: { status: 'CANCELLED' } });
        return { ...summary, alreadyPaid: false, error: capacityError };
      }
      rejection = { reason: 'inventory_reassigned', error: capacityError };
      break;
    }
    await tx.registration.update({
      where: { id: registration.id },
      data: { status: 'CONFIRMED', inventoryExpiresAt: null, ...(paymentIntentId ? { stripePaymentId: paymentIntentId, paidAmountCents } : {}) },
    });
  }

  if (rejection) {
    const paymentEvidence = paymentIntentId ? { stripePaymentId: paymentIntentId } : {};
    await tx.registration.updateMany({ where: { ticketOrderId: invoice.ticketOrderId }, data: { status: 'CANCELLED', inventoryExpiresAt: null, ...paymentEvidence } });
    await tx.groupOrder.updateMany({ where: { ticketOrderId: invoice.ticketOrderId }, data: { status: 'CANCELLED', ...paymentEvidence } });
    await tx.ticketInvoice.update({ where: { id: invoice.id }, data: { status: 'VOID', voidedAt: now } });
    await tx.ticketOrder.update({ where: { id: invoice.ticketOrderId }, data: { paymentStatus: 'CANCELLED' } });
    return {
      ...summary, alreadyPaid: false, error: rejection.error,
      rejection: { reason: rejection.reason, subject: rejectionSubject(invoice, eventId) },
    };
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
    data: { paymentStatus: 'PAID', status: 'ACTIVE', paidAt: now, ...(paymentIntentId ? { stripePaymentId: paymentIntentId } : {}) },
  });
  await tx.registration.updateMany({
    where: { ticketOrderId: invoice.ticketOrderId, groupSeat: { isNot: null } },
    data: { status: 'GROUP_RESERVED' },
  });
  return { ...summary, alreadyPaid: false };
}

export type StripeInvoiceHoldSnapshot = {
  id: string;
  status: RegistrationStatus;
  inventoryExpiresAt: Date | null;
};

/**
 * Before Stripe finalizes and emails an invoice, extend every order seat to `until`, restoring
 * swept seats only when capacity and discount uses are still available. Writes nothing on refusal.
 */
export async function reserveStripeInvoiceHoldInTransaction(
  tx: Prisma.TransactionClient,
  input: { invoiceId: string; eventId: string; until: Date; now: Date }
): Promise<{ ok: true; previous: StripeInvoiceHoldSnapshot[] } | { ok: false; error: string }> {
  const invoice = await tx.ticketInvoice.findFirst({
    where: { id: input.invoiceId, status: 'OUTSTANDING', ticketOrder: { eventId: input.eventId, paymentStatus: 'PENDING' } },
    include: invoiceSettlementInclude,
  });
  if (!invoice) return { ok: false, error: 'Outstanding invoice not found' };
  for (const registration of invoice.ticketOrder.registrations) {
    if (registration.groupSeat?.revokedAt) return { ok: false, error: 'An invoice seat has been revoked' };
    if (registration.status !== 'PENDING' && registration.status !== 'CANCELLED') {
      return { ok: false, error: 'Invoice seats are no longer awaiting payment' };
    }
  }
  const discountError = await lapsedDiscountError(tx, invoice, input.eventId, input.now);
  if (discountError) return { ok: false, error: discountError.message };
  for (const registration of invoice.ticketOrder.registrations) {
    const capacityError = await orderCapacityError(tx, invoice, registration, input.eventId, input.now);
    if (capacityError) return { ok: false, error: capacityError };
  }
  await tx.registration.updateMany({
    where: { ticketOrderId: invoice.ticketOrderId, status: { in: ['PENDING', 'CANCELLED'] } },
    data: { status: 'PENDING', inventoryExpiresAt: input.until },
  });
  return {
    ok: true,
    previous: invoice.ticketOrder.registrations.map(({ id, status, inventoryExpiresAt }) => ({ id, status, inventoryExpiresAt })),
  };
}

/** Undo a reservation whose invoice never reached the customer, unless a later write changed the seat. */
export async function restoreStripeInvoiceHoldInTransaction(
  tx: Prisma.TransactionClient,
  input: { previous: StripeInvoiceHoldSnapshot[]; until: Date }
): Promise<void> {
  for (const row of input.previous) {
    await tx.registration.updateMany({
      where: { id: row.id, status: 'PENDING', inventoryExpiresAt: input.until },
      data: { status: row.status, inventoryExpiresAt: row.inventoryExpiresAt },
    });
  }
}

/** Copy the Stripe due date onto the local invoice and order, and hold pending seats past it. */
export async function alignStripeInvoiceHoldInTransaction(
  tx: Prisma.TransactionClient,
  input: { invoiceId: string; ticketOrderId: string; dueAt: Date }
): Promise<boolean> {
  const aligned = await tx.ticketInvoice.updateMany({
    where: { id: input.invoiceId, status: 'OUTSTANDING' },
    data: { dueAt: input.dueAt },
  });
  if (aligned.count === 0) return false;
  await tx.ticketOrder.updateMany({
    where: { id: input.ticketOrderId, paymentStatus: 'PENDING' },
    data: { dueAt: input.dueAt },
  });
  await tx.registration.updateMany({
    where: { ticketOrderId: input.ticketOrderId, status: 'PENDING' },
    data: { inventoryExpiresAt: stripeInvoiceHoldExpiresAt(input.dueAt) },
  });
  return true;
}

/** Mirror a Stripe void: the invoice can no longer be paid, so release its seats. */
export async function voidTicketInvoiceInTransaction(
  tx: Prisma.TransactionClient,
  input: { ticketOrderId: string; now: Date }
): Promise<number> {
  const voided = await tx.ticketInvoice.updateMany({
    where: { ticketOrderId: input.ticketOrderId, status: 'OUTSTANDING' },
    data: { status: 'VOID', voidedAt: input.now },
  });
  if (voided.count === 0) return 0;
  await tx.ticketOrder.updateMany({
    where: { id: input.ticketOrderId, paymentStatus: 'PENDING' },
    data: { paymentStatus: 'CANCELLED' },
  });
  await tx.groupOrder.updateMany({
    where: { ticketOrderId: input.ticketOrderId, status: { in: ['PENDING', 'EXPIRED'] } },
    data: { status: 'CANCELLED', paymentStatus: 'CANCELLED' },
  });
  const released = await tx.registration.updateMany({
    where: { ticketOrderId: input.ticketOrderId, status: 'PENDING' },
    data: { status: 'CANCELLED' },
  });
  return released.count;
}

/**
 * Stripe can still collect an uncollectible invoice, so keep it outstanding but stop holding
 * seats. A later payment settles only if capacity remains.
 */
export async function releaseStripeInvoiceHoldInTransaction(
  tx: Prisma.TransactionClient,
  input: { ticketOrderId: string }
): Promise<number> {
  const released = await tx.registration.updateMany({
    where: { ticketOrderId: input.ticketOrderId, status: 'PENDING', ticketOrder: { invoice: { is: { status: 'OUTSTANDING' } } } },
    data: { status: 'CANCELLED' },
  });
  return released.count;
}
