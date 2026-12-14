/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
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
    if (
      !order ||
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
          (refund?.charge && objectId(refund.charge) !== charge.id)))
    )
      return signal("capture_provider_mismatch", owner.invoiceId);
    const id = `invoice-capture-refund:${owner.invoiceId}:${paymentId}`;
    const previous = await tx.auditLog.findUnique({ where: { id } });
    const state = previous?.diff as Prisma.JsonObject | null;
    const succeeded =
      refund?.status === "succeeded" && refund.amount === amount;
    const fullCharge =
      !!charge && charge.amount_refunded === amount && charge.refunded;
    const failed = refund?.status === "failed" || refund?.status === "canceled";
    // A success is durable. An unrelated failed/cancelled refund cannot own or undo it.
    if (state?.refundStatus === "succeeded") {
      if (
        state.stripeRefundId === null &&
        succeeded &&
        (!state.stripeChargeId ||
          objectId(refund!.charge) === state.stripeChargeId)
      ) {
        await tx.auditLog.update({
          where: { id },
          data: { diff: { ...state, stripeRefundId: refund!.id } },
        });
      }
      return { kind: "applied", transitions: [] };
    }
    if (failed) return { kind: "applied", transitions: [] };
    if (!succeeded && !fullCharge)
      return signal("capture_refund_requires_allocation", owner.invoiceId);
    const diff = {
      refundStatus: "succeeded",
      stripeRefundId: succeeded ? refund!.id : null,
      stripeChargeId: charge?.id ?? null,
    };
    await tx.auditLog.upsert({
      where: { id },
      update: { diff },
      create: {
        id,
        actorType: "SYSTEM",
        actorId: "stripe",
        action: "invoice.capture_refund",
        entityType: "StripeInvoice",
        entityId: owner.invoiceId,
        diff,
      },
    });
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
