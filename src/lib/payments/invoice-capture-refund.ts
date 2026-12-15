/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { stripe } from "@/lib/stripe";
import { chargeIsFullyRefunded, createPrismaPaymentStateStore, stripeObjectId, type StripeEventLike, type PaymentLifecycleResult } from "@/lib/registration-payment-state";
import { runInventoryTransactionWithClient } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { syncGroupSeatStatus } from "@/lib/registrations/group-seat-state";
import { invoiceDueDateHoldsEnabled } from "@/lib/ticketing/invoice-due-holds";
import { captureDiagnostic, captureReview, captureReviewInTransaction, readCapture, type InvoiceCapture } from "./invoice-capture-evidence";
import { pendingRefundFailedAlert } from "./lifecycle-alerts";

const exactRefundSchema = z.object({
  id: z.string().min(1), amount: z.number().int().positive().safe(), currency: z.string().length(3),
  payment_intent: z.unknown().transform(stripeObjectId), charge: z.unknown().transform(stripeObjectId),
  status: z.enum(["pending", "requires_action", "succeeded", "failed", "canceled"]),
});
type ExactRefund = z.infer<typeof exactRefundSchema>;
const restorationChargeSchema = z.object({
  id: z.string(), payment_intent: z.unknown().transform(stripeObjectId), currency: z.string(),
  amount: z.number().int().positive().safe(), amount_refunded: z.number().int().nonnegative().safe(), refunded: z.boolean(),
});
type Transitions = PaymentLifecycleResult["transitions"];
const empty = (): PaymentLifecycleResult => ({ handled: true, replayed: false, transitions: [], audits: 0 });

/** Local ownership precedes every provider lookup. null preserves historical card/invoice handling. */
export async function handleInvoiceCaptureRefund(event: StripeEventLike): Promise<PaymentLifecycleResult | null> {
  if (!invoiceDueDateHoldsEnabled() || !["charge.refunded", "refund.created", "refund.updated", "refund.failed"].includes(event.type)) return null;
  const object = event.data.object as { payment_intent?: unknown } | null;
  const paymentId = stripeObjectId(object?.payment_intent);
  if (!paymentId) return empty();
  const capture = await readCapture(prisma, paymentId);
  if (capture.kind === "absent") {
    const local = await prisma.registration.findFirst({ where: { stripePaymentId: paymentId }, select: { id: true } });
    if (local) return null;
    const pending = await prisma.pendingRefund.findFirst({ where: { paymentIntentId: paymentId }, select: { stripeRefundId: true } });
    if (pending) return null;
    const group = await prisma.groupOrder.findFirst({ where: { stripePaymentId: paymentId }, select: { id: true } });
    if (group) return null;
    captureDiagnostic("unrelated_payment", { eventId: event.id, paymentId });
    return empty();
  }
  const signal = async (reason: string, refundId?: string | null) => {
    await captureReview(prisma, paymentId, reason);
    captureDiagnostic(reason, { eventId: event.id, paymentId, refundId });
    return empty();
  };
  if (capture.kind === "invalid") return signal("capture_invalid");
  let refundId = event.type === "charge.refunded" ? null : stripeObjectId(event.data.object);
  let raw: unknown;
  try {
    if (event.type === "charge.refunded") {
      if (stripeObjectId(event.data.object) !== capture.data.chargeId) return signal("provider_mismatch");
      // Stripe's charge aggregate is never a refund status. A bounded list only discovers an ID.
      const list = await stripe.refunds.list({ charge: capture.data.chargeId, limit: 2 });
      if (list.has_more || list.data.length !== 1) return signal("refund_identity_unknown");
      refundId = stripeObjectId(list.data[0]);
    }
    if (!refundId) return signal("refund_identity_unknown");
    raw = await stripe.refunds.retrieve(refundId);
  } catch {
    // Unknown provider outcomes are retained for review, not retried or converted to success.
    return signal("provider_unavailable", refundId);
  }
  const parsed = exactRefundSchema.safeParse(raw);
  if (!parsed.success) return signal("refund_outcome_unknown", refundId);
  if (parsed.data.id !== refundId || parsed.data.payment_intent !== paymentId || parsed.data.charge !== capture.data.chargeId ||
    parsed.data.currency !== capture.data.currency) return signal("provider_mismatch", refundId);
  const tracked = await prisma.pendingRefund.findUnique({ where: { stripeRefundId: refundId } });
  if (tracked) {
    if (tracked.paymentIntentId !== paymentId) return signal("provider_mismatch", refundId);
    if (["succeeded", "failed", "canceled"].includes(parsed.data.status)) {
      const resolved = await createPrismaPaymentStateStore().resolvePendingRefund({ stripeRefundId: refundId,
        status: parsed.data.status === "succeeded" ? "SUCCEEDED" : "FAILED" });
      if (resolved && parsed.data.status !== "succeeded") pendingRefundFailedAlert(tracked, event.id, refundId);
      await captureReview(prisma, paymentId, null);
    }
    captureDiagnostic("tracked_refund", { eventId: event.id, refundId, paymentId });
    return empty();
  }
  // Charge state can veto restoration, never authorize cancellation. Transactional sibling
  // markers also veto restoration, including when this provider snapshot predates their commit.
  let fullyRefunded = false;
  if (["failed", "canceled"].includes(parsed.data.status)) {
    let charge;
    try { charge = restorationChargeSchema.safeParse(await stripe.charges.retrieve(capture.data.chargeId)); }
    catch { return signal("provider_unavailable", refundId); }
    if (!charge.success || charge.data.id !== capture.data.chargeId || charge.data.payment_intent !== paymentId ||
      charge.data.amount !== capture.data.amountCents || charge.data.currency !== capture.data.currency) return signal("provider_mismatch", refundId);
    fullyRefunded = chargeIsFullyRefunded(charge.data);
  }
  let transitions: Transitions;
  try {
    transitions = await runInventoryTransactionWithClient(prisma, tx => applyExactRefund(tx, capture.data, parsed.data, event.id, fullyRefunded));
  } catch (error) {
    captureDiagnostic("application_failed", { eventId: event.id, refundId, paymentId });
    throw error;
  }
  captureDiagnostic(parsed.data.status, { eventId: event.id, refundId, paymentId });
  return { ...empty(), transitions, audits: transitions.length };
}

/** One reversible transaction owns the refund state, all seats, group state, and transition audits. */
async function applyExactRefund(tx: Prisma.TransactionClient, expected: InvoiceCapture, refund: ExactRefund, eventId: string, fullyRefunded: boolean): Promise<Transitions> {
  const current = await readCapture(tx, expected.paymentId);
  const review = async (reason: string) => { await captureReviewInTransaction(tx, expected.paymentId, reason); return []; };
  if (current.kind !== "valid" || JSON.stringify(current.data) !== JSON.stringify(expected)) return review("capture_changed");
  const order = await tx.ticketOrder.findFirst({ where: {
    id: expected.orderId, eventId: expected.eventId, stripeInvoiceId: expected.invoiceId, paymentStatus: "PAID",
    amountCents: expected.amountCents, currency: expected.currency,
    invoice: { id: expected.ticketInvoiceId, status: "PAID", amountCents: expected.amountCents, currency: expected.currency },
  }, include: { registrations: true } });
  if (!order?.registrations.length || order.registrations.some(row => row.stripePaymentId !== expected.paymentId || row.eventId !== expected.eventId)) return review("capture_order_mismatch");
  if (await tx.pendingRefund.findUnique({ where: { stripeRefundId: refund.id } })) return review("refund_tracked");
  if (refund.amount !== expected.amountCents) return review("refund_requires_allocation");
  const marker = await tx.auditLog.findUnique({ where: { id: `invoice-capture-review:${expected.paymentId}` } });
  const markerDiff = marker?.diff as Prisma.JsonObject | null;
  const captureDrift = markerDiff?.captureDrift === true;

  const id = `invoice-capture-refund:${refund.id}`;
  const prior = await tx.auditLog.findUnique({ where: { id } });
  const previous = prior?.diff as Prisma.JsonObject | null;
  if (prior && (prior.action !== "invoice.capture_refund" || prior.entityId !== expected.paymentId ||
    previous?.paymentId !== expected.paymentId || previous.amountCents !== refund.amount)) return review("refund_state_invalid");
  // Exact failed/canceled observations are final for this refund ID. A delayed provider read
  // cannot revive it. Success may be reversed by failure/cancellation, never by pending.
  // This marker and seat writes share the serializable transaction and its bounded retry.
  if ((["failed", "canceled"].includes(String(previous?.status)) && previous?.status !== refund.status) ||
    (previous?.status === "succeeded" && ["pending", "requires_action"].includes(refund.status))) return [];
  let applied = previous?.applied === true;
  const cancellationAuditIds = Array.isArray(previous?.cancellationAuditIds) ? previous.cancellationAuditIds.filter((value): value is string => typeof value === "string") : [];
  const transitions: Transitions = [];
  const restoring = refund.status === "failed" || refund.status === "canceled";
  const siblings = await tx.auditLog.findMany({ where: {
    action: "invoice.capture_refund", entityType: "StripeCapture", entityId: expected.paymentId, id: { not: id },
  } });
  const siblingSucceeded = siblings.some(entry => {
    const diff = entry.diff as Prisma.JsonObject | null;
    return diff?.paymentId === expected.paymentId && diff.amountCents === expected.amountCents && diff.status === "succeeded" && diff.applied === true;
  });
  // Remember a final failure even while drift blocks seat writes, so clearing drift cannot
  // authorize an older success. A matching terminal replay can finish deferred restoration.
  if (captureDrift && !restoring) return [];
  if (!captureDrift && ((refund.status === "succeeded" && (!applied || !cancellationAuditIds.length)) || (restoring && applied && !fullyRefunded && !siblingSucceeded))) {
    for (const row of order.registrations) {
      let restore: Prisma.JsonObject | undefined;
      if (row.status === "CANCELLED") {
        const history = await tx.auditLog.findMany({ where: { entityType: "Registration", entityId: row.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
        const latest = history.find(entry => {
          const diff = entry.diff as Prisma.JsonObject | null;
          return typeof diff?.status === "string" && (diff.previousStatus !== diff.status || entry.action === "registration.cancel");
        });
        restore = latest?.diff as Prisma.JsonObject | undefined;
        if (latest?.action !== "registration.external_refund" || restore?.captureId !== expected.paymentId ||
          !["CONFIRMED", "GROUP_RESERVED"].includes(String(restore.previousStatus))) continue;
        if (!restoring) {
          // Adopt the original cancellation without inventing a second seat transition.
          cancellationAuditIds.push(latest.id);
          continue;
        }
        if (restore.stripeRefundId !== refund.id && !cancellationAuditIds.includes(latest.id)) continue;
      } else if (restoring || !["CONFIRMED", "GROUP_RESERVED"].includes(row.status)) continue;
      const status = restoring ? restore!.previousStatus as "CONFIRMED" | "GROUP_RESERVED" : "CANCELLED";
      await tx.registration.update({ where: { id: row.id }, data: { status } });
      const group = await syncGroupSeatStatus(tx, row.id, status, restore);
      const cancellation = await tx.auditLog.create({ data: {
        actorType: "SYSTEM", actorId: "stripe", action: restoring ? "registration.refund_failed" : "registration.external_refund",
        entityType: "Registration", entityId: row.id, diff: {
          stripeEventId: eventId, stripeRefundId: refund.id, captureId: expected.paymentId,
          previousStatus: row.status, status, ...group,
        } as Prisma.InputJsonObject,
      } });
      if (!restoring) cancellationAuditIds.push(cancellation.id);
      transitions.push({ registrationId: row.id, from: row.status, to: status });
    }
    applied = !restoring;
  }
  const diff = { paymentId: expected.paymentId, amountCents: refund.amount, status: refund.status, applied, cancellationAuditIds };
  await tx.auditLog.upsert({ where: { id }, update: { diff }, create: {
    id, actorType: "SYSTEM", actorId: "stripe", action: "invoice.capture_refund", entityType: "StripeCapture", entityId: expected.paymentId, diff,
  } });
  if (!captureDrift) await captureReviewInTransaction(tx, expected.paymentId, refund.status === "succeeded" && order.registrations.some(row => ["CHECKED_IN", "DISPUTED"].includes(row.status)) ? "protected_seats" : null);
  return transitions;
}
