/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Inventory adapters also run in ordinary Node (Playwright and PostgreSQL proofs).
// Keep this policy free of Next's server-only marker; the flag is never NEXT_PUBLIC.
import type Stripe from 'stripe';

/** Deliberately strict: only the exact opt-in enables the owner-controlled path. */
export function invoiceDueDateHoldsEnabled(): boolean {
  return process.env.STRIPE_INVOICE_DUE_DATE_HOLDS === 'true';
}

/** Confirm one immutable provider response before persisting its deadline and sending. */
export function confirmedInvoiceDueAt(invoice: Stripe.Invoice, expected: {
  stripeInvoiceId: string; invoiceId: string; orderId: string; eventId: string;
}, now = new Date()): Date {
  const seconds = invoice.due_date;
  const due = typeof seconds === 'number' ? new Date(seconds * 1000) : new Date(NaN);
  if (invoice.id !== expected.stripeInvoiceId || invoice.collection_method !== 'send_invoice' ||
    invoice.status !== 'open' || !Number.isSafeInteger(seconds) || !Number.isFinite(due.getTime()) || due <= now ||
    invoice.metadata?.ticketInvoiceId !== expected.invoiceId || invoice.metadata?.ticketOrderId !== expected.orderId ||
    invoice.metadata?.eventId !== expected.eventId) throw new Error('Unconfirmed Stripe invoice due date');
  return due;
}
