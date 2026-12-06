/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  handleInvoiceEvent: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/stripe', () => ({
  stripe: { webhooks: { constructEvent: (body: string) => JSON.parse(body) } },
  getStripe: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('@/lib/payments/stripe-invoice-webhook', () => ({
  handleStripeInvoiceEvent: mocks.handleInvoiceEvent,
}));

import { POST } from '@/app/api/webhooks/stripe/route';
import {
  STRIPE_INVOICE_EVENT_TYPES,
  isStripeInvoiceEventType,
  stripeInvoicePayment,
} from '@/lib/payments/stripe-invoice-settlement';
import { isKnownStripeWebhookEventType } from '@/lib/registration-payment-state';
import {
  STRIPE_INVOICE_SETTLEMENT_GRACE_MS,
  effectiveInventoryExpiresAt,
  holdsUntilStripeInvoiceDue,
  stripeInvoiceHoldExpiresAt,
} from '@/lib/ticketing/inventory-policy';
import {
  activePendingWhere,
  expiredPendingWhere,
  hasActiveInventoryReservation,
} from '@/app/(public)/events/[eventSlug]/register/inventory-core';

const DAY = 86_400_000;
const createdAt = new Date('2026-11-01T12:00:00Z');
const dueAt = new Date('2026-12-11T12:00:00Z');

function webhook(type: string) {
  return POST(new NextRequest('http://localhost/api/webhooks/stripe', {
    method: 'POST',
    headers: { 'stripe-signature': 'synthetic' },
    body: JSON.stringify({ id: 'evt_525', type, data: { object: { id: 'in_525', object: 'invoice' } } }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = 'synthetic';
});

describe('Stripe invoice hold policy (#525)', () => {
  it('holds a Stripe-sent invoice until the grace period after its due date', () => {
    expect(STRIPE_INVOICE_SETTLEMENT_GRACE_MS).toBe(7 * DAY);
    expect(stripeInvoiceHoldExpiresAt(dueAt)).toEqual(new Date(dueAt.getTime() + 7 * DAY));
    const inventoryExpiresAt = stripeInvoiceHoldExpiresAt(dueAt);
    const stripeOrder = { stripeInvoiceId: 'in_525', paymentStatus: 'PENDING' };
    expect(effectiveInventoryExpiresAt({ createdAt, inventoryExpiresAt, ticketOrder: stripeOrder })).toEqual(inventoryExpiresAt);
    expect(hasActiveInventoryReservation({ status: 'PENDING', createdAt, inventoryExpiresAt, ticketOrder: stripeOrder }, new Date(dueAt.getTime() - 1))).toBe(true);
  });

  it.each([
    ['no order', null],
    ['an unsent invoice', { stripeInvoiceId: null, paymentStatus: 'PENDING' }],
    ['a settled order', { stripeInvoiceId: 'in_525', paymentStatus: 'PAID' }],
    ['a cancelled order', { stripeInvoiceId: 'in_525', paymentStatus: 'CANCELLED' }],
  ])('keeps the 60-minute ceiling for %s', (_label, ticketOrder) => {
    expect(holdsUntilStripeInvoiceDue(ticketOrder)).toBe(false);
    expect(effectiveInventoryExpiresAt({ createdAt, inventoryExpiresAt: stripeInvoiceHoldExpiresAt(dueAt), ticketOrder }))
      .toEqual(new Date(createdAt.getTime() + 60 * 60 * 1000));
  });

  it('counts unexpired Stripe invoice holds as occupying and keeps them out of the sweep', () => {
    const now = new Date('2026-11-20T12:00:00Z');
    const stripeHold = {
      inventoryExpiresAt: { gt: now },
      ticketOrder: { is: { stripeInvoiceId: { not: null }, paymentStatus: 'PENDING' } },
    };
    expect(activePendingWhere(now).OR).toContainEqual(stripeHold);
    expect(expiredPendingWhere({ eventId: 'event-525' }, now)).toMatchObject({
      eventId: 'event-525',
      status: 'PENDING',
      AND: [{ NOT: stripeHold }],
    });
  });
});

describe('Stripe invoice payment extraction (#525)', () => {
  it('reads the payment intent from the paid invoice payment', () => {
    expect(stripeInvoicePayment({
      id: 'in_525', amount_paid: 1000, currency: 'usd',
      payments: { data: [
        { status: 'canceled', payment: { type: 'payment_intent', payment_intent: 'pi_old' } },
        { status: 'paid', payment: { type: 'payment_intent', payment_intent: { id: 'pi_paid' } } },
      ] },
    })).toEqual({ stripeInvoiceId: 'in_525', paymentIntentId: 'pi_paid', amountPaidCents: 1000, currency: 'usd', paidPaymentCount: 1 });
  });

  it('counts every captured payment so split payments can be routed to reconciliation', () => {
    expect(stripeInvoicePayment({
      id: 'in_525', amount_paid: 1000, currency: 'usd',
      payments: { data: [
        { status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_part_1' } },
        { status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_part_2' } },
      ] },
    })).toMatchObject({ paymentIntentId: 'pi_part_1', paidPaymentCount: 2 });
  });

  it('reports an out-of-band payment without a payment intent', () => {
    expect(stripeInvoicePayment({ id: 'in_525', amount_paid: 0, currency: 'usd', payments: { data: [] } }))
      .toEqual({ stripeInvoiceId: 'in_525', paymentIntentId: null, amountPaidCents: 0, currency: 'usd', paidPaymentCount: 0 });
  });
});

describe('Stripe invoice webhook dispatch (#525)', () => {
  it('recognizes the invoice lifecycle events it settles', () => {
    expect([...STRIPE_INVOICE_EVENT_TYPES]).toEqual(['invoice.paid', 'invoice.voided', 'invoice.marked_uncollectible']);
    for (const type of STRIPE_INVOICE_EVENT_TYPES) {
      expect(isStripeInvoiceEventType(type)).toBe(true);
      expect(isKnownStripeWebhookEventType(type)).toBe(true);
    }
    expect(isStripeInvoiceEventType('invoice.payment_succeeded')).toBe(false);
  });

  it.each([...STRIPE_INVOICE_EVENT_TYPES])('routes %s to invoice settlement and acknowledges success', async (type) => {
    mocks.handleInvoiceEvent.mockResolvedValue({ ok: true });
    const response = await webhook(type);
    expect(response.status).toBe(200);
    expect(mocks.handleInvoiceEvent).toHaveBeenCalledWith(expect.objectContaining({ id: 'evt_525', type }));
  });

  it('returns 500 so Stripe retries when settlement cannot be recorded', async () => {
    mocks.handleInvoiceEvent.mockResolvedValue({ ok: false });
    expect((await webhook('invoice.paid')).status).toBe(500);
    mocks.handleInvoiceEvent.mockRejectedValue(new Error('database unavailable'));
    expect((await webhook('invoice.paid')).status).toBe(500);
  });

  it('does not route unrelated invoice events', async () => {
    expect((await webhook('invoice.payment_succeeded')).status).toBe(200);
    expect(mocks.handleInvoiceEvent).not.toHaveBeenCalled();
  });
});
