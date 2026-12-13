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
export class InvoiceIssuanceEligibilityError extends Error {}
export function assertInvoiceIssuanceEligible<T>(value: T | string | null): asserts value is T {
  if (value === 'expired') throw new InvoiceIssuanceEligibilityError('The invoice seat hold has expired. Create a new order before sending a Stripe invoice.');
  if (value === 'capacity') throw new InvoiceIssuanceEligibilityError('The invoice seats are no longer available.');
  if (!value || typeof value === 'string') return fail();
}
const fail = () => { throw new Error('Stripe invoice issuance requires reconciliation'); };
const sending = new Map<string, Promise<Stripe.Invoice>>();
// Journal finite issuance; retry unknown creates only within 23 hours, before Stripe's 24-hour minimum retention.
export async function issueStripeInvoice(local: LocalInvoice, readEligible: (tx: Prisma.TransactionClient) => Promise<LocalInvoice | string | null>, finiteDeadline: boolean): Promise<{ stripeInvoiceId: string; hostedInvoiceUrl: string | null | undefined } | { error: string }> {
  const stripe = getStripe(), eventId = local.ticketOrder.eventId, id = invoiceIssuanceId(local.id);
  const audit = { id, actorType: 'SYSTEM' as const, actorId: 'stripe', action: 'invoice.issuance_started', entityType: 'TicketInvoice', entityId: local.id };
  const claim = !finiteDeadline || local.ticketOrder.stripeInvoiceId ? null : await runInventoryTransaction(async tx => {
    const current = await readEligible(tx); assertInvoiceIssuanceEligible(current);
    // A concurrent legacy binding cannot be opted into finite holds.
    if (current.ticketOrder.stripeInvoiceId && !await tx.auditLog.findUnique({ where: { id } })) return fail();
    return tx.auditLog.upsert({ where: { id }, update: {}, create: { ...audit, diff: { startedAt: new Date().toISOString() } } });
  });
  const journal = (claim?.diff ?? {}) as { startedAt: string; stripeInvoiceId?: string };
  let stripeInvoiceId = local.ticketOrder.stripeInvoiceId ?? journal.stripeInvoiceId;
  if (!stripeInvoiceId) {
    const age = Date.now() - Date.parse(journal.startedAt);
    if (finiteDeadline && (!Number.isFinite(age) || age < 0 || age >= 23 * 3600_000)) return fail();
    const customer = await stripe.customers.create({
      email: local.ticketOrder.billingEmail, name: local.ticketOrder.billingCompany, address: { line1: local.ticketOrder.billingAddress.slice(0, 200) },
      metadata: { ticketOrderId: local.ticketOrderId, eventId },
    }, { idempotencyKey: `conference-os-invoice-customer-${local.ticketOrderId}` });
    // Recheck after the customer request: an unusually slow call cannot reopen the create window.
    if (finiteDeadline && Date.now() - Date.parse(journal.startedAt) >= 23 * 3600_000) return fail();
    stripeInvoiceId = (await stripe.invoices.create({
      customer: customer.id, collection_method: 'send_invoice', auto_advance: false, days_until_due: 30,
      description: `${local.ticketOrder.event.name} registration`,
      metadata: { ticketInvoiceId: local.id, ticketOrderId: local.ticketOrderId, eventId },
    }, { idempotencyKey: `conference-os-invoice-${local.id}` })).id;
    if (finiteDeadline) await runInventoryTransaction(async tx => {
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
  if (finiteDeadline && !identityMatches(invoice)) return fail();
  if (invoice.status === 'draft' && !invoice.lines.data.length) {
    await stripe.invoiceItems.create({
      customer: typeof invoice.customer === 'string' ? invoice.customer : invoice.customer!.id,
      invoice: stripeInvoiceId, amount: local.amountCents, currency: local.currency,
      description: `${local.ticketOrder.event.name} registration (${local.number})`,
    }, { idempotencyKey: `conference-os-invoice-item-${local.id}` });
    invoice = await stripe.invoices.retrieve(stripeInvoiceId);
  }
  if ((finiteDeadline && !identityMatches(invoice)) || invoice.amount_due !== local.amountCents || invoice.currency !== local.currency) return fail();
  // Commit identity and capacity while the draft is unpayable, before finalization.
  await runInventoryTransaction(async tx => {
    const current = await readEligible(tx); assertInvoiceIssuanceEligible(current);
    if (current.amountCents !== local.amountCents || current.currency !== local.currency) return fail();
    if (!finiteDeadline && await tx.auditLog.findUnique({ where: { id } })) return fail();
    if (current.ticketOrder.stripeInvoiceId && current.ticketOrder.stripeInvoiceId !== stripeInvoiceId) return fail();
    if (current.ticketOrder.stripeInvoiceId && finiteDeadline) return;
    if (!current.ticketOrder.stripeInvoiceId && invoice.status !== 'draft') return fail();
    await tx.ticketOrder.update({ where: { id: current.ticketOrderId }, data: { stripeInvoiceId, paymentMethod: 'STRIPE' } });
    await tx.registration.updateMany({ where: { ticketOrderId: current.ticketOrderId }, data: { inventoryExpiresAt: STRIPE_INVOICE_OPEN_HOLD_UNTIL } });
  });
  if (invoice.status === 'draft') {
    invoice = await stripe.invoices.retrieve(stripeInvoiceId);
    if (invoice.amount_due !== local.amountCents || invoice.currency !== local.currency) return fail();
  }
  if (invoice.status === 'draft') {
    invoice = await stripe.invoices.finalizeInvoice(stripeInvoiceId, {}, { idempotencyKey: `conference-os-invoice-finalize-${local.id}` });
    // Finalization returned new evidence; a retrieved open invoice was already checked.
    if (invoice.amount_due !== local.amountCents || invoice.currency !== local.currency) return fail();
  }
  if (finiteDeadline && !identityMatches(invoice)) return fail();
  if (invoice.status === 'paid') return { stripeInvoiceId, hostedInvoiceUrl: invoice.hosted_invoice_url };
  if (finiteDeadline && invoice.status === 'open' && ((Number.isSafeInteger(invoice.due_date) && new Date(invoice.due_date! * 1000) <= new Date()) ||
    (local.ticketOrder.stripeInvoiceId && local.ticketOrder.registrations.some(row => row.inventoryExpiresAt && row.inventoryExpiresAt <= new Date())))) assertInvoiceIssuanceEligible('expired');
  // Snapshot this immutable response once, before any send. No clock-dependent binding follows send.
  const dueAt = finiteDeadline ? confirmedInvoiceDueAt(invoice, expected) : null, deliveryId = `${id}:delivery`;
  const shouldSend = dueAt === null ? invoice.status === 'open' : await runInventoryTransaction(async tx => {
    const current = await readEligible(tx); assertInvoiceIssuanceEligible(current);
    if (current.ticketOrder.stripeInvoiceId !== stripeInvoiceId ||
      current.amountCents !== local.amountCents || current.currency !== local.currency) return fail();
    const finite = current.ticketOrder.registrations.filter(row => row.inventoryExpiresAt?.getTime() !== STRIPE_INVOICE_OPEN_HOLD_UNTIL.getTime());
    if (finite.some(row => row.inventoryExpiresAt?.getTime() !== dueAt.getTime()) ||
      (finite.length && (current.dueAt.getTime() !== dueAt.getTime() || current.ticketOrder.dueAt.getTime() !== dueAt.getTime()))) return fail();
    if (!finite.length) {
      await tx.ticketOrder.update({ where: { id: current.ticketOrderId }, data: { dueAt } });
      await tx.ticketInvoice.update({ where: { id: current.id }, data: { dueAt } });
      await tx.registration.updateMany({ where: { ticketOrderId: current.ticketOrderId }, data: { inventoryExpiresAt: dueAt } });
    }
    const attempt = await tx.auditLog.findUnique({ where: { id } }), evidence = (attempt?.diff ?? {}) as Prisma.JsonObject;
    const delivery = await tx.auditLog.findUnique({ where: { id: deliveryId } });
    if (delivery) {
      const state = delivery.diff as Prisma.JsonObject;
      if (state.delivered === true) return false;
      const age = Date.now() - delivery.createdAt.getTime();
      if (age < 0 || age >= 23 * 3600_000) return fail();
      return delivery.createdAt;
    }
    // Historical attempts lack a safe retry timestamp; require delivery reconciliation.
    if (evidence.sendAttempted === true || finite.length) return fail();
    await tx.auditLog.upsert({ where: { id }, update: { diff: { ...evidence, sendAttempted: true } }, create: { ...audit, diff: { stripeInvoiceId, sendAttempted: true } } });
    const started = await tx.auditLog.create({ data: { id: deliveryId, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.delivery_started',
      entityType: 'TicketInvoiceDelivery', entityId: stripeInvoiceId, createdAt: new Date(), diff: { delivered: false } } });
    return started.createdAt;
  });
  if (!shouldSend) return { stripeInvoiceId, hostedInvoiceUrl: invoice.hosted_invoice_url };
  const send = async () => {
    if (dueAt && await runInventoryTransaction(async tx => ((await tx.auditLog.findUniqueOrThrow({ where: { id: deliveryId } })).diff as Prisma.JsonObject).delivered === true)) return invoice;
    if (shouldSend instanceof Date && (Date.now() < shouldSend.getTime() || Date.now() - shouldSend.getTime() >= 23 * 3600_000)) return fail();
    const sent = await stripe.invoices.sendInvoice(stripeInvoiceId, {}, { idempotencyKey: `conference-os-invoice-send-${local.id}` });
    if (dueAt && (!identityMatches(sent) || !['open', 'paid'].includes(sent.status ?? '') || sent.amount_due !== local.amountCents ||
      sent.currency !== local.currency || sent.due_date !== dueAt.getTime() / 1000)) return fail();
    if (dueAt) await runInventoryTransaction(tx => tx.auditLog.update({ where: { id: deliveryId }, data: { diff: { delivered: true } } }));
    return sent;
  };
  // Coalesce only the delivery request, never independent issuance or binding transactions.
  const work = sending.get(id) ?? send().finally(() => { sending.delete(id); }); sending.set(id, work);
  return { stripeInvoiceId, hostedInvoiceUrl: (await work).hosted_invoice_url };
}
