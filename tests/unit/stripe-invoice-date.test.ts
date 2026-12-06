/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it } from 'vitest';
import { stripeInvoiceDueAt } from '@/lib/payments/invoice-settlement';
import { effectiveInventoryExpiresAt } from '@/lib/ticketing/inventory-policy';
import { isKnownStripeWebhookEventType } from '@/lib/registration-payment-state';

it.each([undefined, null, '', '1700000000', NaN, Infinity, -1, 0, 1.5, 1e20])('rejects missing or malformed Stripe due date %s', value => {
  expect(() => stripeInvoiceDueAt(value)).toThrow('Invalid Stripe invoice due date');
});
it('uses Stripe seconds and extends only issued invoice holds', () => {
  const due = stripeInvoiceDueAt(1800000000), createdAt = new Date(due.getTime() - 30 * 86400_000);
  const registration = { createdAt, inventoryExpiresAt: due };
  expect(due.toISOString()).toBe('2027-01-15T08:00:00.000Z');
  expect(effectiveInventoryExpiresAt(registration).getTime()).toBe(createdAt.getTime() + 3600_000);
  expect(effectiveInventoryExpiresAt({ ...registration, ticketOrder: { stripeInvoiceId: 'issued:in_issued' } })).toEqual(due);
});
it.each(['invoice.paid', 'invoice.voided', 'invoice.marked_uncollectible'])('recognizes authenticated invoice lifecycle %s', type => {
  expect(isKnownStripeWebhookEventType(type)).toBe(true);
});
it('caps a two-hour-old legacy draft despite a stored thirty-day expiry (#525 fix1)', () => {
  const createdAt = new Date('2026-12-06T00:00:00Z');
  const inventoryExpiresAt = new Date(createdAt.getTime() + 30 * 86400_000);
  expect(effectiveInventoryExpiresAt({ createdAt, inventoryExpiresAt, ticketOrder: { stripeInvoiceId: 'in_legacy' } }))
    .toEqual(new Date(createdAt.getTime() + 3600_000));
});
