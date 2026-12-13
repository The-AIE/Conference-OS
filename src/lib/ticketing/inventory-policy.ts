/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { invoiceDueDateHoldsEnabled } from './invoice-due-holds';

// A ceiling for local unpaid holds; sent Stripe invoices retain their seats.
export const STRIPE_INVOICE_OPEN_HOLD_UNTIL = new Date('9999-12-31T23:59:59.999Z');
// Existing invoices were stored with paymentMethod INVOICE; their provider id also owns seats.
export const STRIPE_INVOICE_ORDER_WHERE = {
  stripeInvoiceId: { not: null },
  invoice: { status: 'OUTSTANDING' as const },
};
// Single-card checkout retains its shorter Stripe deadline and webhook grace.
export const UNPAID_ORDER_HOLD_MINUTES = 60;
export const UNPAID_ORDER_HOLD_MS = UNPAID_ORDER_HOLD_MINUTES * 60 * 1000;
export const UNPAID_ORDER_HOLD_NOTICE =
  `Before Stripe invoicing begins, unpaid invoice and group orders hold seats for up to ${UNPAID_ORDER_HOLD_MINUTES} minutes. Invoice payment terms do not extend the hold. After it expires, ticket confirmation depends on availability.`;

export const LEGACY_PENDING_HOLD_MS = 45 * 60 * 1000;
export function inventoryHoldCutoffs(now: Date) {
  return {
    unpaidHoldCutoff: new Date(now.getTime() - UNPAID_ORDER_HOLD_MS),
    legacyHoldCutoff: new Date(now.getTime() - LEGACY_PENDING_HOLD_MS),
  };
}
export const CANCELLED_GROUP_PAYMENT_NOTICE =
  "This group order is cancelled and its seats are not confirmed. If you paid, contact the organizer to check whether your refund has succeeded, is pending, or needs manual reconciliation.";

export type InventoryReservation = {
  createdAt: Date;
  inventoryExpiresAt: Date | null;
  ticketOrder: { stripeInvoiceId: string | null; paymentMethod: string; invoice: { status: string } | null } | null;
};
/** Load the complete object-policy contract, including an explicit null for non-invoice seats. */
export const INVENTORY_RESERVATION_SELECT = {
  status: true, createdAt: true, inventoryExpiresAt: true,
  ticketOrder: { select: { stripeInvoiceId: true, paymentMethod: true, invoice: { select: { status: true } } } },
} as const;
type HoldRule = { invoice?: true; paymentMethod?: string; maxAgeMs?: number; createdAfter?: Date; expiry: 'stored' | 'missing' | 'sentinel' | 'any' };

// One policy supplies the object evaluator and both database adapters. A finite deadline
// belongs only to Stripe invoice rows; ordinary unpaid rows retain the 60-minute ceiling.
function pendingHoldRules(): HoldRule[] {
  return [
    { invoice: true, paymentMethod: 'INVOICE', expiry: 'any' },
    { invoice: true, expiry: 'missing' },
    { invoice: true, expiry: 'stored' },
    { expiry: 'sentinel', createdAfter: new Date(0) },
    { expiry: 'stored', maxAgeMs: UNPAID_ORDER_HOLD_MS },
    { expiry: 'missing', maxAgeMs: LEGACY_PENDING_HOLD_MS },
  ];
}
export function effectiveInventoryExpiresAt(registration: InventoryReservation): Date {
  // Keep the pre-foundation object contract unchanged unless explicitly enabled.
  if (!invoiceDueDateHoldsEnabled()) {
    if (registration.inventoryExpiresAt?.getTime() === STRIPE_INVOICE_OPEN_HOLD_UNTIL.getTime()) return STRIPE_INVOICE_OPEN_HOLD_UNTIL;
    const createdAt = registration.createdAt.getTime();
    return new Date(Math.min(
      registration.inventoryExpiresAt?.getTime() ?? createdAt + LEGACY_PENDING_HOLD_MS,
      createdAt + UNPAID_ORDER_HOLD_MS,
    ));
  }
  if (registration.ticketOrder === undefined || (registration.ticketOrder && registration.ticketOrder.invoice === undefined)) {
    throw new Error('Invoice inventory state must be loaded');
  }
  const deadlines = pendingHoldRules().flatMap(rule => {
    const order = registration.ticketOrder, expires = registration.inventoryExpiresAt;
    if (rule.invoice && (order?.stripeInvoiceId == null || order.invoice?.status !== 'OUTSTANDING' || (rule.paymentMethod && order.paymentMethod !== rule.paymentMethod))) return [];
    if (rule.createdAfter && registration.createdAt <= rule.createdAfter) return [];
    if (rule.expiry === 'missing' && expires !== null) return [];
    if (rule.expiry === 'stored' && expires === null) return [];
    if (rule.expiry === 'sentinel' && expires?.getTime() !== STRIPE_INVOICE_OPEN_HOLD_UNTIL.getTime()) return [];
    return [Math.min(
      rule.maxAgeMs ? registration.createdAt.getTime() + rule.maxAgeMs : STRIPE_INVOICE_OPEN_HOLD_UNTIL.getTime(),
      rule.expiry === 'stored' ? expires!.getTime() : STRIPE_INVOICE_OPEN_HOLD_UNTIL.getTime(),
    )];
  });
  return new Date(Math.max(...deadlines));
}

export function reservationHoldWindows(now: Date) {
  return pendingHoldRules().map(rule => ({
    ...rule,
    createdAfter: rule.createdAfter ?? (rule.maxAgeMs ? new Date(now.getTime() - rule.maxAgeMs) : null),
    expiresAfter: rule.expiry === 'stored' ? now : null,
    expiresAt: rule.expiry === 'sentinel' ? STRIPE_INVOICE_OPEN_HOLD_UNTIL : null,
  }));
}

// Flag-off adapters retain the established query shapes and bounds.
export function pendingHoldWindows(now: Date) {
  const { unpaidHoldCutoff, legacyHoldCutoff } = inventoryHoldCutoffs(now);
  return [
    { createdAfter: new Date(0), expiresAfter: null, expiresAt: STRIPE_INVOICE_OPEN_HOLD_UNTIL },
    { createdAfter: unpaidHoldCutoff, expiresAfter: now },
    { createdAfter: new Date(Math.max(unpaidHoldCutoff.getTime(), legacyHoldCutoff.getTime())), expiresAfter: null },
  ];
}
