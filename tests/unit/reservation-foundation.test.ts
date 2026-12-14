/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { effectiveInventoryExpiresAt, INVENTORY_RESERVATION_SELECT, STRIPE_INVOICE_OPEN_HOLD_UNTIL } from '@/lib/ticketing/inventory-policy';
import { invoiceDueDateHoldsEnabled } from '@/lib/ticketing/invoice-due-holds';
import { activePendingWhere } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
const now = new Date('2026-12-06T12:00:00Z'), due = new Date(now.getTime() + 86400_000);
const reservation = { createdAt: new Date(now.getTime() - 7200_000), inventoryExpiresAt: due,
  ticketOrder: { stripeInvoiceId: 'in_fixture', paymentMethod: 'STRIPE', invoice: { status: 'OUTSTANDING' } } };
afterEach(() => vi.unstubAllEnvs());
it.each([undefined, '', 'false', 'TRUE', '1', ' true ', 'malformed', 'true'])('exact flag %s gates all new policy behavior', flag => {
  vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', flag);
  expect(invoiceDueDateHoldsEnabled()).toBe(flag === 'true');
  expect(effectiveInventoryExpiresAt(reservation)).toEqual(flag === 'true' ? due : new Date(reservation.createdAt.getTime() + 3600_000));
  if (flag !== 'true') expect(activePendingWhere(now)).toEqual({ status: 'PENDING', OR: [
    { ticketOrder: { stripeInvoiceId: { not: null }, invoice: { status: 'OUTSTANDING' } } },
    { createdAt: { gt: new Date(0) }, inventoryExpiresAt: STRIPE_INVOICE_OPEN_HOLD_UNTIL },
    { createdAt: { gt: new Date(now.getTime() - 3600_000) }, inventoryExpiresAt: { gt: now } },
    { createdAt: { gt: new Date(now.getTime() - 2700_000) }, inventoryExpiresAt: null },
  ] });
});
it('pins the complete owning-order select contract', () => {
  expect(INVENTORY_RESERVATION_SELECT).toEqual({ status: true, createdAt: true, inventoryExpiresAt: true,
    ticketOrder: { select: { stripeInvoiceId: true, paymentMethod: true, invoice: { select: { status: true } } } } });
});
it('rejects missing relation state while accepting an explicitly loaded no-order row', () => {
  vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
  // @ts-expect-error Simulate an incomplete production reader.
  expect(() => effectiveInventoryExpiresAt({ ...reservation, ticketOrder: undefined })).toThrow('Invoice inventory state must be loaded');
  // @ts-expect-error Simulate an order without its invoice relation.
  expect(() => effectiveInventoryExpiresAt({ ...reservation, ticketOrder: { ...reservation.ticketOrder, invoice: undefined } })).toThrow('Invoice inventory state must be loaded');
  expect(effectiveInventoryExpiresAt({ ...reservation, ticketOrder: null })).toEqual(new Date(reservation.createdAt.getTime() + 3600_000));
});
it('pins the organizer foundation scope and opt-in behavior', () => {
  expect(readFileSync('docs/user/organizer.md', 'utf8')).toContain('The reservation foundation is default-off. Only `STRIPE_INVOICE_DUE_DATE_HOLDS=true` enables finite invoice reservation reads; other values retain the existing behavior. This foundation does not issue finite invoices. With the flag enabled, an outstanding Stripe-bound order stored with payment method `STRIPE` and a finite seat expiry counts until that exact instant. Legacy `INVOICE` orders, null expiries on outstanding Stripe-bound orders, and sentinel holds retain their protection. Ordinary unpaid holds retain their 60-minute ceiling, and legacy rows without an expiry retain 45 minutes. Checkout, discount counts, inventory queries, and deferred sponsor grants read the owning order; individual invoice-owned seats still refuse card checkout and matching stale card captures follow the existing refund path.');
  expect(readFileSync('docs/user/organizer.md', 'utf8')).toContain('With the same default-off flag enabled, a paid invoice needs an authoritative provider capture time or a previously validated capture receipt before settlement changes seats. Missing time and amount or currency drift create durable manual-review evidence for that capture without requesting a refund. After drift review clears, clean settlement applies a retained full successful refund in the same transaction without another refund event. Later authoritative evidence can reconcile it; a clean owner, amount, and currency recheck may reuse the same capture’s validated time. Settlement checks authoritative charge state and retained refund evidence: full, partial, and pending refunds before settlement preserve seats for review. Exact tracked refunds finish their pending reconciliation and organizer feed without changing seats. Refund application requires the exact capture owner, receipt, and bound paid order, or unambiguous historical invoice, order, payment, and charge ownership. Unsafe evidence preserves seats for manual review. The exact refund status is authoritative: pending, failed, and cancelled refunds cannot be upgraded by a charge aggregate. Pending refunds preserve seats until successful completion. Ordinary card refunds retain their existing handling. Full successful capture refunds cancel eligible confirmed and unclaimed group seats; checked-in and disputed seats remain unchanged. Partial refunds require manual allocation. Unrelated failed or cancelled refunds cannot undo a recorded success. Dispute history and refund retry workers are outside this change.');
});
