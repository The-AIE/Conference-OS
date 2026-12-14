/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import type {
  CanonicalCharge,
  CanonicalRefund,
  StripeEventLike,
  PaymentLifecycleResult,
} from "@/lib/registration-payment-state";
import { prisma } from "@/lib/db";
import { stripe } from "@/lib/stripe";
import { createLogger } from "@/lib/logger";
import { runInventoryTransactionWithClient } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { syncGroupSeatStatus } from "@/lib/registrations/group-seat-state";
import { invoiceDueDateHoldsEnabled } from "@/lib/ticketing/invoice-due-holds";
import { captureOwnerId, readCapture, writeCaptureAudit, type CaptureOwner } from "./invoice-capture-evidence";

const log = createLogger("invoice-capture-refund");
type Transitions = PaymentLifecycleResult["transitions"];
type HistoricalCapture = { owner: CaptureOwner;
  receipt: { amountCents: number; currency: string; stripeChargeId: string } };
export type CaptureRefundResult =
  | { kind: "not_invoice" }
  | { kind: "manual_review" | "pending" | "non_success" }
  | { kind: "applied" | "compatibility_handled"; transitions: Transitions };
const objectId = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : value?.id;

const refundEvidence = z.object({
  paymentIntentId: z.string().min(1),
  stripeRefundId: z.string().min(1).nullable(),
  stripeChargeId: z.string().min(1).nullable(),
  amountCents: z.number().int().nonnegative().safe(),
  currency: z.string().length(3).nullable(),
  refundStatus: z.enum(["succeeded", "failed", "canceled", "pending", "requires_action"]),
});

/** One bounded canonical record per capture, including deliveries before invoice settlement. */
export async function retainCaptureRefund(
  tx: Prisma.TransactionClient, paymentId: string,
  refund: CanonicalRefund | null, charge: Omit<CanonicalCharge, "refunds"> | null,
) {
  const id = `invoice-capture-refund:${paymentId}`;
  const previous = await tx.auditLog.findUnique({ where: { id } });
  const parsed = refundEvidence.safeParse(previous?.diff);
  if (previous && (!parsed.success || previous.action !== "invoice.capture_refund" ||
    previous.entityType !== "StripeCapture" || previous.entityId !== paymentId ||
    parsed.data.paymentIntentId !== paymentId)) return { kind: "invalid" } as const;
  const prior = parsed.success ? parsed.data : null;
  if ((refund && (objectId(refund.payment_intent) !== paymentId ||
    (charge && objectId(refund.charge) !== charge.id))) ||
    (charge && (objectId(charge.payment_intent) !== paymentId ||
      !Number.isSafeInteger(charge.amount_refunded) || charge.amount_refunded < 0 ||
      charge.amount_refunded > charge.amount ||
      (charge.refunded && charge.amount_refunded !== charge.amount))) ||
    (prior?.stripeChargeId && (charge?.id ?? objectId(refund?.charge)) &&
      prior.stripeChargeId !== (charge?.id ?? objectId(refund?.charge)))) return { kind: "invalid" } as const;
  if (!refund && (!charge?.amount_refunded || (prior?.stripeRefundId && prior.refundStatus !== "succeeded")))
    return { kind: "valid", state: prior } as const;
  const candidate = refundEvidence.safeParse({
    paymentIntentId: paymentId,
    stripeRefundId: refund?.id ?? null,
    stripeChargeId: charge?.id ?? objectId(refund?.charge) ?? null,
    amountCents: refund?.amount ?? charge?.amount_refunded ?? 0,
    currency: refund?.currency ?? charge?.currency ?? null,
    refundStatus: refund?.status ?? (charge?.refunded || (charge && charge.amount_refunded < charge.amount) ? "succeeded" : "pending"),
  });
  if (!candidate.success) return { kind: "invalid" } as const;
  let state = candidate.data;
  if (prior?.refundStatus === "succeeded" &&
    (state.refundStatus !== "succeeded" || state.amountCents <= prior.amountCents)) {
    state = prior.stripeRefundId === null && refund?.status === "succeeded" && refund.amount === prior.amountCents &&
      (!prior.stripeChargeId || objectId(refund.charge) === prior.stripeChargeId)
      ? { ...prior, stripeRefundId: refund.id } : prior;
  }
  if (JSON.stringify(state) !== JSON.stringify(prior))
    await writeCaptureAudit(tx, id, "invoice.capture_refund", "StripeCapture", paymentId, state, { diff: state });
  return { kind: "valid", state } as const;
}

/** Refund consumers must distinguish an ordinary checkout from unsafe invoice evidence. */
export async function applyInvoiceCaptureRefund(
  paymentId: string,
  refund: CanonicalRefund | null,
  charge: CanonicalCharge | null,
  event: StripeEventLike,
): Promise<CaptureRefundResult> {
  if (!invoiceDueDateHoldsEnabled()) return { kind: "not_invoice" };
  const refundPaymentId = objectId(refund?.payment_intent);
  if (refundPaymentId && refundPaymentId !== paymentId) {
    const alternate = await applyInvoiceCaptureRefund(refundPaymentId, refund, charge, event);
    if (alternate.kind !== "not_invoice") return alternate;
  }
  // Classify by exact keys before opening an inventory transaction or retaining evidence.
  const classified = await prisma.auditLog.findUnique({ where: { id: captureOwnerId(paymentId) }, select: { id: true } });
  let historical: HistoricalCapture | null = null;
  let invalid = false;
  try {
    if (!classified) {
      let orders = await prisma.ticketOrder.findMany({ where: {
        stripeInvoiceId: { not: null }, registrations: { some: { stripePaymentId: paymentId } },
      }, include: { invoice: true }, take: 2 });
      if (!orders.length) {
        if (await prisma.registration.findFirst({ where: { stripePaymentId: paymentId }, select: { id: true } }))
          return { kind: "not_invoice" };
        const payments = await stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: paymentId }, limit: 2 });
        if (!payments.data.length && !payments.has_more) return { kind: "not_invoice" };
        invalid = payments.has_more || payments.data.length !== 1 ||
          objectId(payments.data[0]?.payment.payment_intent) !== paymentId;
        const invoiceId = objectId(payments.data[0]?.invoice);
        if (!invalid && invoiceId) orders = await prisma.ticketOrder.findMany({
          where: { stripeInvoiceId: invoiceId }, include: { invoice: true }, take: 2,
        });
      }
      const local = orders.length === 1 ? orders[0] : null;
      invalid ||= !local?.invoice || !local.stripeInvoiceId;
      if (!invalid && local?.invoice && local.stripeInvoiceId) {
        const invoice = await stripe.invoices.retrieve(local.stripeInvoiceId, { expand: ["payments"] });
        const intent = await stripe.paymentIntents.retrieve(paymentId);
        const payment = invoice.payments?.data[0];
        const chargeId = objectId(intent.latest_charge);
        invalid = invoice.id !== local.stripeInvoiceId || invoice.status !== "paid" ||
          (invoice.metadata?.ticketInvoiceId !== undefined && invoice.metadata.ticketInvoiceId !== local.invoice.id) ||
          (invoice.metadata?.ticketOrderId !== undefined && invoice.metadata.ticketOrderId !== local.id) ||
          (invoice.metadata?.eventId !== undefined && invoice.metadata.eventId !== local.eventId) || invoice.payments?.has_more !== false || invoice.payments.data.length !== 1 ||
          payment?.status !== "paid" || payment.payment.type !== "payment_intent" || objectId(payment.payment.payment_intent) !== paymentId ||
          payment.amount_paid !== local.amountCents || payment.currency !== local.currency ||
          invoice.amount_paid !== local.amountCents || invoice.amount_due !== local.amountCents || invoice.currency !== local.currency ||
          intent.id !== paymentId || intent.status !== "succeeded" || intent.amount !== local.amountCents ||
          intent.amount_received !== local.amountCents || intent.currency !== local.currency || !chargeId;
        if (!invalid && chargeId) historical = {
          owner: { invoiceId: local.stripeInvoiceId, ticketInvoiceId: local.invoice.id, orderId: local.id, eventId: local.eventId },
          receipt: { amountCents: local.amountCents, currency: local.currency, stripeChargeId: chargeId },
        };
      }
    }
  } catch {
    throw new Error("Invoice refund verification unavailable");
  }
  return runInventoryTransactionWithClient(prisma, tx =>
    applyInvoiceCaptureRefundInTransaction(tx, paymentId, refund, charge, event, historical, invalid));
}

/** Reuse settlement's serializable transaction; provider evidence is already loaded. */
export async function applyInvoiceCaptureRefundInTransaction(
  tx: Prisma.TransactionClient, paymentId: string, refund: CanonicalRefund | null,
  charge: Omit<CanonicalCharge, "refunds"> | null, event: { id?: string },
  historical: HistoricalCapture | null = null, invalid = false,
): Promise<CaptureRefundResult> {
  const current = await readCapture(tx, paymentId);
  const capture = current.kind === "absent" && historical ? { kind: "historical" as const, ...historical } : current;
  const signal = async (
    reason: string,
    invoiceId?: string,
  ): Promise<CaptureRefundResult> => {
    await writeCaptureAudit(tx, `invoice-capture-refund-review:${paymentId}`, "invoice.capture_refund_reconciliation", "StripeInvoice", invoiceId ?? paymentId,
      { reason, disposition: "manual_review" });
    log.warn("Invoice capture refund requires manual review", { reason });
    return { kind: "manual_review" };
  };
  if (invalid) return signal("capture_owner_invalid");
  if ((capture.kind === "applied" || capture.kind === "review" || capture.kind === "historical") &&
    ((charge && (charge.amount !== capture.receipt.amountCents ||
      (capture.receipt.stripeChargeId && charge.id !== capture.receipt.stripeChargeId) ||
      (charge.currency !== undefined && charge.currency !== capture.receipt.currency))) ||
      (refund?.charge && objectId(refund.charge) !== capture.receipt.stripeChargeId) ||
      (refund?.currency !== undefined && refund.currency !== capture.receipt.currency)))
    return signal("capture_provider_mismatch", capture.owner.invoiceId);
  const canonical = await retainCaptureRefund(tx, paymentId, refund, charge);
  if (canonical.kind === "invalid") return signal("capture_provider_mismatch");
  if (capture.kind === "absent") return signal("capture_owner_missing");
  if (capture.kind === "corrupt") return signal("capture_owner_invalid");
  const { owner } = capture;
  if (capture.kind !== "applied" && capture.kind !== "historical")
    return signal("capture_receipt_invalid", owner.invoiceId);
  const state = canonical.state;
  if ((state?.currency && state.currency !== capture.receipt.currency) ||
    (state?.stripeChargeId && state.stripeChargeId !== capture.receipt.stripeChargeId))
    return signal("capture_provider_mismatch", owner.invoiceId);
  const order = await tx.ticketOrder.findFirst({
    where: {
      id: owner.orderId,
      eventId: owner.eventId,
      stripeInvoiceId: owner.invoiceId,
      paymentStatus: "PAID",
      invoice: { id: owner.ticketInvoiceId, status: "PAID", amountCents: capture.receipt.amountCents, currency: capture.receipt.currency },
    },
    include: { registrations: true },
  });
  const bindings = await tx.ticketOrder.findMany({ where: { stripeInvoiceId: owner.invoiceId }, select: { id: true }, take: 2 });
  if (
    bindings.length !== 1 || !order ||
    !order.registrations.length ||
    order.currency !== capture.receipt.currency ||
    order.amountCents !== capture.receipt.amountCents ||
    order.registrations.some(
      (row) =>
        row.eventId !== owner.eventId ||
        (row.stripePaymentId !== paymentId && (capture.kind === "historical" || row.stripePaymentId !== null)),
    )
  ) {
    return signal("capture_order_unavailable", owner.invoiceId);
  }
  if (
    canonical.state?.stripeRefundId &&
    (await tx.pendingRefund.findUnique({
      where: { stripeRefundId: canonical.state.stripeRefundId },
    }))
  ) {
    return signal("capture_refund_tracked", owner.invoiceId);
  }
  if (!canonical.state && !refund && !charge?.amount_refunded) return { kind: "non_success" };
  const amount = capture.receipt.amountCents;
  if (charge && charge.amount_refunded > 0 &&
    (charge.amount_refunded !== amount || !charge.refunded) && state?.refundStatus !== "succeeded")
    return signal("capture_refund_requires_allocation", owner.invoiceId);
  if (!state || state.amountCents !== amount || state.refundStatus !== "succeeded") {
    if (state && state.amountCents === amount) {
      if (["failed", "canceled"].includes(state.refundStatus)) return { kind: "non_success" };
      if (["pending", "requires_action"].includes(state.refundStatus)) return { kind: "pending" };
    }
    return signal("capture_refund_requires_allocation", owner.invoiceId);
  }
  const transitions: Transitions = [];
  for (const seat of order.registrations) {
    // Checked-in attendees and disputed seats require an organizer decision.
    if (!["CONFIRMED", "GROUP_RESERVED"].includes(seat.status)) continue;
    await tx.registration.update({
      where: { id: seat.id },
      data: { status: "CANCELLED" },
    });
    const group = await syncGroupSeatStatus(tx, seat.id, "CANCELLED");
    await writeCaptureAudit(tx, null, "registration.external_refund", "Registration", seat.id, {
      stripeEventId: event.id,
      invoiceId: owner.invoiceId,
      stripeRefundId: state.stripeRefundId,
      previousStatus: seat.status,
      status: "CANCELLED",
      ...group,
    } as Prisma.InputJsonObject);
    transitions.push({
      registrationId: seat.id,
      from: seat.status,
      to: "CANCELLED",
    });
  }
  return { kind: capture.kind === "historical" ? "compatibility_handled" : "applied", transitions };
}
