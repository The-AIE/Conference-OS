/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// A ceiling for unpaid holds until Stripe invoice issuance extends them.
// Single-card checkout retains its shorter Stripe deadline and webhook grace.
export const UNPAID_ORDER_HOLD_MINUTES = 60;
export const UNPAID_ORDER_HOLD_MS = UNPAID_ORDER_HOLD_MINUTES * 60 * 1000;
export const UNPAID_ORDER_HOLD_NOTICE =
  `Unpaid invoice and group orders hold seats for up to ${UNPAID_ORDER_HOLD_MINUTES} minutes. Sending a Stripe invoice extends the hold to its due date. After it expires, ticket confirmation depends on availability.`;

export const LEGACY_PENDING_HOLD_MS = 45 * 60 * 1000;
export function inventoryHoldCutoffs(now: Date) {
  return {
    unpaidHoldCutoff: new Date(now.getTime() - UNPAID_ORDER_HOLD_MS),
    legacyHoldCutoff: new Date(now.getTime() - LEGACY_PENDING_HOLD_MS),
  };
}
export const CANCELLED_GROUP_PAYMENT_NOTICE =
  "This group order is cancelled and its seats are not confirmed. If you paid, contact the organizer to check whether your refund has succeeded, is pending, or needs manual reconciliation.";

export function effectiveInventoryExpiresAt(registration: {
  createdAt: Date;
  ticketOrder?: { stripeInvoiceId?: string | null } | null;
  inventoryExpiresAt: Date | null;
}): Date {
  // Only the serializable successful-open issuance path writes this durable marker.
  if (registration.ticketOrder?.stripeInvoiceId?.startsWith('issued:') && registration.inventoryExpiresAt) return registration.inventoryExpiresAt;
  const createdAt = registration.createdAt.getTime();
  return new Date(Math.min(
    registration.inventoryExpiresAt?.getTime() ?? createdAt + LEGACY_PENDING_HOLD_MS,
    createdAt + UNPAID_ORDER_HOLD_MS,
  ));
}


// Each window is an alternative way a PENDING row can still own inventory.
// Both query adapters consume these same bounds; null means a legacy row.
export function pendingHoldWindows(now: Date) {
  const { unpaidHoldCutoff, legacyHoldCutoff } = inventoryHoldCutoffs(now);
  return [
    { createdAfter: unpaidHoldCutoff, expiresAfter: now },
    { createdAfter: new Date(Math.max(unpaidHoldCutoff.getTime(), legacyHoldCutoff.getTime())), expiresAfter: null },
  ];
}
