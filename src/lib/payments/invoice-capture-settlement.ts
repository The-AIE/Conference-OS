/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type Stripe from "stripe";
import { prisma } from "@/lib/db";
import { stripe } from "@/lib/stripe";
import { createLogger } from "@/lib/logger";
import { runInventoryTransaction } from "@/app/(public)/events/[eventSlug]/register/inventory";
import { stripeObjectId } from "./stripe-object-id";
import { captureId, captureSchema, recordCapture, recordCaptureReview, type CaptureReviewReason } from "./invoice-capture-evidence";
import { refundCapturedPayment } from "./rejected-payment-refund";
import type { markInvoicePaidInTransaction, cancelInvoiceInTransaction } from "./ticket-invoice";

type Event = { type: Stripe.Event.Type; data: { object: { id: string; metadata?: Record<string, string> } } };
type Settlement = { mark: typeof markInvoicePaidInTransaction; cancel: typeof cancelInvoiceInTransaction };
const log = createLogger("invoice-capture");
const cents = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const currency = (value: unknown): string | null => typeof value === "string" && /^[a-z]{3}$/.test(value) ? value : null;

export async function handleInvoiceCaptureSettlement(event: Event, settlement: Settlement) {
  try {
    return await settle(event, settlement);
  } catch {
    // Preserve delivery retry without letting a provider payload or database parameter reach logs.
    log.error("Invoice capture processing failed", undefined, { code: "PAY_INVOICE_CAPTURE_FAILED" });
    throw new Error("Invoice capture processing failed");
  }
}

async function settle(event: Event, { mark, cancel }: Settlement) {
  const invoiceId = stripeObjectId(event.data.object.id, "in");
  if (!invoiceId) return;
  const local = await prisma.ticketInvoice.findFirst({
    where: { ticketOrder: { stripeInvoiceId: invoiceId } }, include: { ticketOrder: true },
  });
  if (!local) return;
  const invoice = await stripe.invoices.retrieve(invoiceId, { expand: ["payments"] });
  if (invoice.id !== invoiceId) return;
  for (const metadata of [event.data.object.metadata, invoice.metadata]) {
    if (metadata && ((metadata.ticketInvoiceId !== undefined && metadata.ticketInvoiceId !== local.id) ||
      (metadata.ticketOrderId !== undefined && metadata.ticketOrderId !== local.ticketOrderId) ||
      (metadata.eventId !== undefined && metadata.eventId !== local.ticketOrder.eventId))) return;
  }
  if (invoice.status !== "paid") {
    if (event.type !== "invoice.paid" && invoice.status === "void") await runInventoryTransaction(async tx => {
      const order = await tx.ticketOrder.findUnique({ where: { id: local.ticketOrderId } });
      if (order?.stripeInvoiceId === invoiceId && order.paymentStatus !== "PAID") await cancel(tx, local.id);
    });
    return;
  }
  const payments = invoice.payments;
  const payment = payments?.has_more === false && payments.data.length === 1 ? payments.data[0] : null;
  const paymentId = payment?.payment.type === "payment_intent" ? stripeObjectId(payment.payment.payment_intent, "pi") : null;
  const intent = paymentId ? await stripe.paymentIntents.retrieve(paymentId) : null;
  const chargeId = stripeObjectId(intent?.latest_charge, "ch");
  const charge = chargeId ? await stripe.charges.retrieve(chargeId) : null;
  const paidTime = invoice.status_transitions?.paid_at;
  const capturedAt = typeof paidTime === "number" && Number.isSafeInteger(paidTime) && paidTime > 0 &&
    Number.isSafeInteger(paidTime * 1000) && paidTime * 1000 <= Date.now() + 60_000 ? paidTime : null;
  const evidence = {
    retrievedPaymentId: stripeObjectId(intent?.id, "pi"), retrievedChargeId: stripeObjectId(charge?.id, "ch"),
    chargePaymentId: stripeObjectId(charge?.payment_intent, "pi"),
    invoiceId, paymentId, chargeId, capturedAt, ticketInvoiceId: local.id, orderId: local.ticketOrderId, eventId: local.ticketOrder.eventId,
    invoiceAmountCents: cents(invoice.amount_paid), invoiceDueCents: cents(invoice.amount_due), invoiceCurrency: currency(invoice.currency),
    paymentAmountCents: cents(payment?.amount_paid), paymentCurrency: currency(payment?.currency),
    intentAmountCents: cents(intent?.amount), receivedAmountCents: cents(intent?.amount_received), intentCurrency: currency(intent?.currency),
    chargeAmountCents: cents(charge?.amount), capturedAmountCents: cents(charge?.amount_captured), chargeCurrency: currency(charge?.currency),
  };
  const identityValid = paymentId && intent?.id === paymentId && intent.status === "succeeded" && payment?.status === "paid" &&
    (chargeId ? charge && charge.id === chargeId &&
      stripeObjectId(charge.payment_intent, "pi") === paymentId && charge.paid && charge.captured : intent.latest_charge == null);
  const result = await runInventoryTransaction(async tx => {
    // Payment ownership and invoice disposition serialize before any refund can be requested.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${paymentId ?? invoiceId}, 665))`;
    const current = await tx.ticketInvoice.findUnique({ where: { id: local.id },
      include: { ticketOrder: { include: { groupOrder: true, registrations: true } } } });
    if (!current || current.ticketOrder.stripeInvoiceId !== invoiceId) return null;
    const review = (reason: CaptureReviewReason) => recordCaptureReview(tx, current.id, paymentId, reason, {
      ...evidence, expectedAmountCents: current.amountCents, expectedCurrency: current.currency,
      registrationIds: current.ticketOrder.registrations.map(row => row.id), groupOrderId: current.ticketOrder.groupOrder?.id ?? null,
    });
    if (!identityValid || !paymentId) { await review("capture_invalid"); return null; }
    const amounts = [evidence.invoiceAmountCents, evidence.invoiceDueCents, evidence.paymentAmountCents,
      evidence.intentAmountCents, evidence.receivedAmountCents, ...(charge ? [evidence.chargeAmountCents, evidence.capturedAmountCents] : [])];
    const currencies = [evidence.invoiceCurrency, evidence.paymentCurrency, evidence.intentCurrency, ...(charge ? [evidence.chargeCurrency] : [])];
    if (amounts.some(amount => amount === null || amount !== current.amountCents) ||
      currencies.some(value => value === null || value !== current.currency)) { await review("capture_drift"); return null; }
    const prior = await tx.auditLog.findUnique({ where: { id: captureId(paymentId) } });
    const parsedPrior = captureSchema.safeParse(prior?.diff);
    if (prior && (!parsedPrior.success || prior.action !== "invoice.capture" || prior.entityType !== "StripeCapture" ||
      prior.entityId !== paymentId || parsedPrior.data.paymentId !== paymentId || parsedPrior.data.orderId !== current.ticketOrderId ||
      parsedPrior.data.ticketInvoiceId !== current.id || parsedPrior.data.eventId !== current.ticketOrder.eventId ||
      parsedPrior.data.invoiceId !== invoiceId || (chargeId && parsedPrior.data.chargeId !== chargeId) ||
      parsedPrior.data.amountCents !== current.amountCents || parsedPrior.data.currency !== current.currency)) {
      await review("capture_identity"); return null;
    }
    if (current.ticketOrder.registrations.some(row => row.stripePaymentId && row.stripePaymentId !== paymentId)) {
      await review("capture_identity"); return null;
    }
    // A stale snapshot with absent charge/time must never refund another delivery's settlement.
    if (current.status === "PAID" || current.ticketOrder.paymentStatus === "PAID") return null;
    if (!chargeId || !capturedAt) {
      await review("capture_evidence_missing");
      await cancel(tx, current.id, "invoice.reservation_cancelled");
      return { rejected: current };
    }
    if (!current.ticketOrder.registrations.length || current.status === "VOID") {
      await review("invoice_seats_not_pending");
      await cancel(tx, current.id, "invoice.reservation_cancelled");
      return { rejected: current };
    }
    const settled = await mark(tx, current.id, current.ticketOrder.eventId, paymentId);
    if ("rejected" in settled) await review("invoice_seats_not_pending");
    else if (!("error" in settled) && !settled.alreadyPaid) await recordCapture(tx, {
      invoiceId, paymentId: paymentId, chargeId, capturedAt, ticketInvoiceId: current.id,
      orderId: current.ticketOrderId, eventId: current.ticketOrder.eventId, amountCents: current.amountCents, currency: current.currency,
    });
    return settled;
  });
  if (!result) return;
  if ("error" in result) throw new Error("Invoice settlement failed");
  if (!("rejected" in result) || !result.rejected) return;
  const order = result.rejected.ticketOrder;
  // An empty order has no refund subject; its durable review remains actionable.
  const subject = order.groupOrder ? { kind: "GROUP_ORDER" as const, id: order.groupOrder.id } :
    order.registrations[0] ? { kind: "REGISTRATION" as const, id: order.registrations[0].id } : null;
  if (!subject) return;
  const refundStatus = await refundCapturedPayment({ id: invoiceId, payment_intent: paymentId, amount_total: invoice.amount_paid } as Stripe.Checkout.Session,
    `ticket-invoice-${invoiceId}`, { ...subject, eventId: order.eventId, reason: "invoice_seats_not_pending" }, { privacySafe: true });
  await prisma.auditLog.upsert({ where: { id: `stripe-invoice-rejected:${invoiceId}` },
    update: refundStatus === "succeeded" ? { diff: { refundStatus } } : {}, create: {
      id: `stripe-invoice-rejected:${invoiceId}`, actorType: "SYSTEM", actorId: "stripe", action: "invoice.payment_rejected",
      entityType: "TicketInvoice", entityId: result.rejected.id, diff: { refundStatus },
    } });
}
