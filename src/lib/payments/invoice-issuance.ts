/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import type { Prisma } from '@prisma/client';
import type Stripe from 'stripe';
import { getStripe } from '@/lib/stripe';
import { runInventoryTransaction } from '@/app/(public)/events/[eventSlug]/register/inventory';
import { confirmedInvoiceDueAt } from '@/lib/ticketing/invoice-due-holds';
import { STRIPE_INVOICE_OPEN_HOLD_UNTIL } from '@/lib/ticketing/inventory-policy';

type LocalInvoice = Prisma.TicketInvoiceGetPayload<{ include: { ticketOrder: { include: {
  registrations: { include: { ticketType: true } }; event: { select: { name: true; slug: true; totalCapacity: true } };
} } } }>;
export const invoiceIssuanceId = (id: string) => `stripe-invoice-issuance:${id}`;
const fail = () => { throw new Error('Stripe invoice issuance requires reconciliation'); };

/** AuditLog is the durable issuance journal. Never retry an unknown create beyond Stripe's
 * minimum 24-hour idempotency retention. The one-hour margin also bounds slow requests.
 * An unresolved attempt remains available for manual reconciliation, never a new invoice.
 */
export async function issueFiniteInvoice(local: LocalInvoice, readEligible: (tx: Prisma.TransactionClient) => Promise<LocalInvoice | string | null>) {
  const stripe = getStripe(), eventId = local.ticketOrder.eventId, id = invoiceIssuanceId(local.id);
  const claim = local.ticketOrder.stripeInvoiceId ? null : await runInventoryTransaction(async tx => {
    const current = await readEligible(tx);
    if (!current || typeof current === 'string') return fail();
    // A legacy sender may have won since preflight. Only an existing enabled
    // journal permits joining its binding; never retroactively opt a legacy invoice in.
    if (current.ticketOrder.stripeInvoiceId && !await tx.auditLog.findUnique({ where: { id } })) return fail();
    return tx.auditLog.upsert({ where: { id }, update: {}, create: {
      id, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.issuance_started',
      entityType: 'TicketInvoice', entityId: local.id, diff: { startedAt: new Date().toISOString() },
    } });
  });
  const journal = (claim?.diff ?? {}) as { startedAt: string; stripeInvoiceId?: string };
  let stripeInvoiceId = local.ticketOrder.stripeInvoiceId ?? journal.stripeInvoiceId;
  if (!stripeInvoiceId) {
    const age = Date.now() - Date.parse(journal.startedAt);
    if (!Number.isFinite(age) || age < 0 || age >= 23 * 3600_000) return fail();
    const customer = await stripe.customers.create({
      email: local.ticketOrder.billingEmail, name: local.ticketOrder.billingCompany,
      address: { line1: local.ticketOrder.billingAddress.slice(0, 200) },
      metadata: { ticketOrderId: local.ticketOrderId, eventId },
    }, { idempotencyKey: `conference-os-invoice-customer-${local.ticketOrderId}` });
    // Recheck after the customer request: an unusually slow call cannot reopen the create window.
    if (Date.now() - Date.parse(journal.startedAt) >= 23 * 3600_000) return fail();
    const created = await stripe.invoices.create({
      customer: customer.id, collection_method: 'send_invoice', auto_advance: false, days_until_due: 30,
      description: `${local.ticketOrder.event.name} registration`,
      metadata: { ticketInvoiceId: local.id, ticketOrderId: local.ticketOrderId, eventId },
    }, { idempotencyKey: `conference-os-invoice-${local.id}` });
    stripeInvoiceId = created.id;
    await runInventoryTransaction(async tx => {
      const current = await tx.auditLog.findUniqueOrThrow({ where: { id } });
      const evidence = current.diff as Prisma.JsonObject;
      if (evidence.stripeInvoiceId && evidence.stripeInvoiceId !== stripeInvoiceId) return fail();
      // A slower create response must not erase another sender's committed claim.
      await tx.auditLog.update({ where: { id }, data: { diff: { ...evidence, stripeInvoiceId } } });
    });
  }
  let invoice = await stripe.invoices.retrieve(stripeInvoiceId);
  const expected = { stripeInvoiceId, invoiceId: local.id, orderId: local.ticketOrderId, eventId };
  const identityMatches = (value: Stripe.Invoice) => value.id === stripeInvoiceId && value.collection_method === 'send_invoice' &&
    value.metadata?.ticketInvoiceId === local.id && value.metadata?.ticketOrderId === local.ticketOrderId && value.metadata?.eventId === eventId;
  if (!identityMatches(invoice)) return fail();
  if (invoice.status === 'draft' && !invoice.lines.data.length) {
    await stripe.invoiceItems.create({
      customer: typeof invoice.customer === 'string' ? invoice.customer : invoice.customer!.id,
      invoice: stripeInvoiceId, amount: local.amountCents, currency: local.currency,
      description: `${local.ticketOrder.event.name} registration (${local.number})`,
    }, { idempotencyKey: `conference-os-invoice-item-${local.id}` });
    invoice = await stripe.invoices.retrieve(stripeInvoiceId);
  }
  if (!identityMatches(invoice) || invoice.amount_due !== local.amountCents || invoice.currency !== local.currency) return fail();
  // The draft cannot be paid. Commit identity and capacity before making it payable.
  // A crash after this commit leaves a recoverable bound invoice with conservative seats.
  await runInventoryTransaction(async tx => {
    const current = await readEligible(tx);
    if (!current || typeof current === 'string' || current.amountCents !== local.amountCents || current.currency !== local.currency) return fail();
    if (current.ticketOrder.stripeInvoiceId) {
      if (current.ticketOrder.stripeInvoiceId !== stripeInvoiceId) return fail();
      return;
    }
    if (invoice.status !== 'draft') return fail();
    await tx.ticketOrder.update({ where: { id: current.ticketOrderId }, data: { stripeInvoiceId, paymentMethod: 'STRIPE' } });
    await tx.registration.updateMany({ where: { ticketOrderId: current.ticketOrderId }, data: { inventoryExpiresAt: STRIPE_INVOICE_OPEN_HOLD_UNTIL } });
  });
  if (invoice.status === 'draft') {
    invoice = await stripe.invoices.finalizeInvoice(stripeInvoiceId, {}, { idempotencyKey: `conference-os-invoice-finalize-${local.id}` });
    // Finalization returned new evidence; a retrieved open invoice was already checked.
    if (invoice.amount_due !== local.amountCents || invoice.currency !== local.currency) return fail();
  }
  // Snapshot this immutable response once, before any send. No clock-dependent binding follows send.
  const dueAt = confirmedInvoiceDueAt(invoice, expected);
  const shouldSend = await runInventoryTransaction(async tx => {
    const current = await readEligible(tx);
    if (!current || typeof current === 'string' || current.ticketOrder.stripeInvoiceId !== stripeInvoiceId ||
      current.amountCents !== local.amountCents || current.currency !== local.currency) return fail();
    const finite = current.ticketOrder.registrations.filter(row => row.inventoryExpiresAt?.getTime() !== STRIPE_INVOICE_OPEN_HOLD_UNTIL.getTime());
    if (finite.some(row => row.inventoryExpiresAt?.getTime() !== dueAt.getTime()) ||
      (finite.length && (current.dueAt.getTime() !== dueAt.getTime() || current.ticketOrder.dueAt.getTime() !== dueAt.getTime()))) return fail();
    if (!finite.length) {
      await tx.ticketOrder.update({ where: { id: current.ticketOrderId }, data: { dueAt } });
      await tx.ticketInvoice.update({ where: { id: current.id }, data: { dueAt } });
      await tx.registration.updateMany({ where: { ticketOrderId: current.ticketOrderId }, data: { inventoryExpiresAt: dueAt } });
    }
    const attempt = await tx.auditLog.findUnique({ where: { id } });
    const evidence = (attempt?.diff ?? {}) as Prisma.JsonObject;
    if (evidence.sendAttempted === true) return false;
    // Commit the single send claim with the deadline. An ambiguous send (including
    // a crash before the request) needs delivery reconciliation, never another email.
    await tx.auditLog.upsert({ where: { id }, update: { diff: { ...evidence, sendAttempted: true } }, create: {
      id, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.issuance_started',
      entityType: 'TicketInvoice', entityId: local.id, diff: { stripeInvoiceId, sendAttempted: true },
    } });
    // Older issuers committed a finite deadline without a send marker. Delivery
    // is unknown for those invoices too; never infer that another email is safe.
    return finite.length === 0;
  });
  if (!shouldSend) return { stripeInvoiceId, hostedInvoiceUrl: invoice.hosted_invoice_url };
  const sent = await stripe.invoices.sendInvoice(stripeInvoiceId, {}, { idempotencyKey: `conference-os-invoice-send-${local.id}` });
  // Validate a new response as evidence, without changing durable binding or re-reading the clock.
  if (!identityMatches(sent) || !['open', 'paid'].includes(sent.status ?? '') || sent.amount_due !== local.amountCents ||
    sent.currency !== local.currency || sent.due_date !== dueAt.getTime() / 1000) return fail();
  return { stripeInvoiceId, hostedInvoiceUrl: sent.hosted_invoice_url };
}
