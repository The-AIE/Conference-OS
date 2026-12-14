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
import { createLogger } from "@/lib/logger";
import { runInventoryTransactionWithClient } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { syncGroupSeatStatus } from "@/lib/registrations/group-seat-state";
import { invoiceDueDateHoldsEnabled } from "@/lib/ticketing/invoice-due-holds";
import { readCapture } from "./invoice-capture-evidence";

const log = createLogger("invoice-capture-refund");
type Transitions = PaymentLifecycleResult["transitions"];
export type CaptureRefundResult =
  | { kind: "not_invoice" }
  | { kind: "manual_review" }
  | { kind: "applied"; transitions: Transitions };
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
  const fullCharge = charge?.refunded === true && charge.amount > 0 && charge.amount_refunded === charge.amount;
  const refundedAmount = charge?.amount_refunded ?? 0;
  const canonicalAmount = Math.max(refund?.status === "succeeded" ? refund.amount : 0, refundedAmount);
  const candidate = refundEvidence.safeParse({
    paymentIntentId: paymentId,
    stripeRefundId: refund?.status === "succeeded" || !refundedAmount ? refund?.id ?? null : null,
    stripeChargeId: charge?.id ?? objectId(refund?.charge) ?? null,
    amountCents: canonicalAmount || refund?.amount || 0,
    currency: charge?.currency ?? refund?.currency ?? null,
    refundStatus: fullCharge || (refundedAmount > 0 && refundedAmount < charge!.amount)
      ? "succeeded" : refundedAmount > 0 && refund?.status !== "succeeded" ? "pending" : refund?.status ?? "pending",
  });
  if (!refund && !charge?.amount_refunded) return { kind: "valid", state: prior } as const;
  if (!candidate.success) return { kind: "invalid" } as const;
  let state = candidate.data;
  if (prior?.refundStatus === "succeeded" &&
    (state.refundStatus !== "succeeded" || state.amountCents <= prior.amountCents)) {
    state = prior.stripeRefundId === null && refund?.status === "succeeded" && refund.amount === prior.amountCents &&
      (!prior.stripeChargeId || objectId(refund.charge) === prior.stripeChargeId)
      ? { ...prior, stripeRefundId: refund.id } : prior;
  }
  if (JSON.stringify(state) !== JSON.stringify(prior)) await tx.auditLog.upsert({
    where: { id }, update: { diff: state },
    create: { id, actorType: "SYSTEM", actorId: "stripe", action: "invoice.capture_refund",
      entityType: "StripeCapture", entityId: paymentId, diff: state },
  });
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
  return runInventoryTransactionWithClient(prisma, async (tx) => {
    const capture = await readCapture(tx, paymentId);
    const signal = async (
      reason: string,
      invoiceId?: string,
    ): Promise<CaptureRefundResult> => {
      const id = `invoice-capture-refund-review:${paymentId}`;
      await tx.auditLog.upsert({
        where: { id },
        update: {},
        create: {
          id,
          actorType: "SYSTEM",
          actorId: "stripe",
          action: "invoice.capture_refund_reconciliation",
          entityType: "StripeInvoice",
          entityId: invoiceId ?? paymentId,
          diff: { reason, disposition: "manual_review" },
        },
      });
      log.warn("Invoice capture refund requires manual review", { reason });
      return { kind: "manual_review" };
    };
    if ((capture.kind === "applied" || capture.kind === "review") &&
      ((charge && (charge.amount !== capture.receipt.amountCents ||
        (capture.receipt.stripeChargeId && charge.id !== capture.receipt.stripeChargeId) ||
        (charge.currency !== undefined && charge.currency !== capture.receipt.currency))) ||
        (refund?.currency !== undefined && refund.currency !== capture.receipt.currency)))
      return signal("capture_provider_mismatch", capture.owner.invoiceId);
    const canonical = await retainCaptureRefund(tx, paymentId, refund, charge);
    if (canonical.kind === "invalid") return signal("capture_provider_mismatch");
    if (capture.kind === "absent") {
      // Keep ordinary checkout's indexed PaymentIntent lookup. Never search audit suffixes.
      const seat = await tx.registration.findFirst({
        where: {
          stripePaymentId: paymentId,
          ticketOrder: { stripeInvoiceId: { not: null } },
        },
        select: { ticketOrder: { select: { stripeInvoiceId: true } } },
      });
      return seat
        ? signal("capture_owner_missing", seat.ticketOrder!.stripeInvoiceId!)
        : { kind: "not_invoice" };
    }
    if (capture.kind === "corrupt") return signal("capture_owner_invalid");
    const { owner } = capture;
    if (capture.kind !== "applied")
      return signal("capture_receipt_invalid", owner.invoiceId);
    const order = await tx.ticketOrder.findFirst({
      where: {
        id: owner.orderId,
        eventId: owner.eventId,
        stripeInvoiceId: owner.invoiceId,
        paymentStatus: "PAID",
        invoice: { id: owner.ticketInvoiceId, status: "PAID" },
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
          (row.stripePaymentId !== null && row.stripePaymentId !== paymentId),
      )
    ) {
      return signal("capture_order_unavailable", owner.invoiceId);
    }
    if (
      refund &&
      (await tx.pendingRefund.findUnique({
        where: { stripeRefundId: refund.id },
      }))
    ) {
      return signal("capture_refund_tracked", owner.invoiceId);
    }
    const amount = capture.receipt.amountCents;
    if (
      (refund && objectId(refund.payment_intent) !== paymentId) ||
      (charge &&
        (objectId(charge.payment_intent) !== paymentId ||
          charge.amount !== amount ||
          (charge.currency !== undefined && charge.currency !== capture.receipt.currency) ||
          (capture.receipt.stripeChargeId && charge.id !== capture.receipt.stripeChargeId) ||
          (refund?.charge && objectId(refund.charge) !== charge.id)))
    )
      return signal("capture_provider_mismatch", owner.invoiceId);
    const state = canonical.state;
    if (!state || state.amountCents !== amount || state.refundStatus !== "succeeded") {
      if (state?.refundStatus === "failed" || state?.refundStatus === "canceled") return { kind: "applied", transitions: [] };
      return signal("capture_refund_requires_allocation", owner.invoiceId);
    }
    const diff = state;
    const transitions: Transitions = [];
    for (const seat of order.registrations) {
      // Checked-in attendees and disputed seats require an organizer decision.
      if (!["CONFIRMED", "GROUP_RESERVED"].includes(seat.status)) continue;
      await tx.registration.update({
        where: { id: seat.id },
        data: { status: "CANCELLED" },
      });
      const group = await syncGroupSeatStatus(tx, seat.id, "CANCELLED");
      await tx.auditLog.create({
        data: {
          actorType: "SYSTEM",
          actorId: "stripe",
          action: "registration.external_refund",
          entityType: "Registration",
          entityId: seat.id,
          diff: {
            stripeEventId: event.id,
            invoiceId: owner.invoiceId,
            stripeRefundId: diff.stripeRefundId,
            previousStatus: seat.status,
            status: "CANCELLED",
            ...group,
          } as Prisma.InputJsonObject,
        },
      });
      transitions.push({
        registrationId: seat.id,
        from: seat.status,
        to: "CANCELLED",
      });
    }
    return { kind: "applied", transitions };
  });
}
