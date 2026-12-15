/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db";
import { createPrismaPaymentStateStore, createStripeCanonicalReader, type StripeCanonicalReader, stripeObjectId, type StripeEventLike, type PaymentLifecycleResult } from "@/lib/registration-payment-state";
import { runInventoryTransactionWithClient } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { syncGroupSeatStatus } from "@/lib/registrations/group-seat-state";
import { invoiceDueDateHoldsEnabled } from "@/lib/ticketing/invoice-due-holds";
import { captureDiagnostic, captureReview, captureReviewInTransaction, lockCapturePayment, readCapture, type InvoiceCapture } from "./invoice-capture-evidence";
import { invoiceSeatCapacity } from "./invoice-capacity";
import { assertDiscountUsable, DiscountNotUsableError } from "@/lib/discount-usage";
import { pendingRefundFailedAlert, safeRefundFailure } from "./lifecycle-alerts";

const exactRefundSchema = z.object({
  id: z.string().min(1), amount: z.number().int().positive().safe(), currency: z.string().length(3),
  payment_intent: z.unknown().transform(stripeObjectId), charge: z.unknown().transform(stripeObjectId),
  failure_reason: z.unknown().optional(),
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
export async function handleInvoiceCaptureRefund(event: StripeEventLike, db: PrismaClient = prisma, reader: StripeCanonicalReader = createStripeCanonicalReader(), recheck = false): Promise<PaymentLifecycleResult | null> {
  if (!invoiceDueDateHoldsEnabled() || !["charge.refunded", "refund.created", "refund.updated", "refund.failed"].includes(event.type)) return null;
  const object = event.data.object as { payment_intent?: unknown } | null;
  const paymentId = stripeObjectId(object?.payment_intent);
  if (!paymentId) return empty();
  // Observe historical binding before ownership: a settlement committing after this read is
  // rechecked under the payment lock. Already-bound historical payments cannot acquire ownership.
  const [binding] = await db.$queryRaw<{ historical: boolean }[]>`SELECT EXISTS (
    SELECT 1 FROM "Registration" WHERE "stripePaymentId" = ${paymentId}
    UNION ALL SELECT 1 FROM "PendingRefund" WHERE "paymentIntentId" = ${paymentId}
    UNION ALL SELECT 1 FROM "GroupOrder" WHERE "stripePaymentId" = ${paymentId}) AS historical`;
  let capture = await readCapture(db, paymentId);
  if (capture.kind === "absent") {
    if (binding.historical) return null;
    capture = await runInventoryTransactionWithClient(db, async tx => {
      await lockCapturePayment(tx, paymentId);
      return readCapture(tx, paymentId);
    });
    if (capture.kind === "absent") {
      captureDiagnostic("unrelated_payment", { eventId: event.id, paymentId });
      return empty();
    }
  }
  const signal = async (reason: string, refundId?: string | null) => {
    await captureReview(db, paymentId, reason);
    captureDiagnostic(reason, { eventId: event.id, paymentId, refundId });
    return empty();
  };
  if (capture.kind === "invalid") return signal("capture_invalid");
  let refundIds: string[] = event.type === "charge.refunded" ? [] : [stripeObjectId(event.data.object) ?? ""];
  if (recheck) {
    const committed = await db.auditLog.findMany({ where: { action: "invoice.capture_refund", entityType: "StripeCapture", entityId: paymentId }, orderBy: { id: "asc" }, take: 21 });
    if (committed.length > 20) return signal("refund_identity_unknown");
    refundIds = committed.map(row => row.id.replace(/^invoice-capture-refund:/, ""));
  }
  const refunds: ExactRefund[] = [];
  let refundId: string | undefined;
  let moneyRefunded = false;
  try {
    if (!refundIds.length) {
      if (stripeObjectId(event.data.object) !== capture.data.chargeId) return signal("provider_mismatch");
      // A bounded list discovers an ID; only retrieval of that exact object can authorize writes.
      const list = await reader.listRefunds?.(capture.data.chargeId);
      if (list?.has_more === false && Array.isArray(list.data) && list.data.length === 0) {
        const charge = validateCaptureCharge(await reader.retrieveCharge(capture.data.chargeId), capture.data);
        if (charge && charge.amount_refunded === 0 && !charge.refunded) return empty();
      }
      if (list?.has_more !== false || !Array.isArray(list.data) || list.data.length !== 1) return signal("refund_identity_unknown");
      refundIds = [stripeObjectId(list.data[0]) ?? ""];
    }
    for (refundId of refundIds) {
      if (!/^re_[a-zA-Z0-9_]{1,200}$/.test(refundId)) return signal("refund_identity_unknown");
      const parsed = exactRefundSchema.safeParse(await reader.retrieveRefund(refundId));
      if (!parsed.success) return signal("refund_outcome_unknown", refundId);
      if (parsed.data.id !== refundId || parsed.data.payment_intent !== paymentId || parsed.data.charge !== capture.data.chargeId ||
        parsed.data.currency !== capture.data.currency) return signal("provider_mismatch", refundId);
      refunds.push(parsed.data);
    }
    if (refunds.some(refund => ["failed", "canceled"].includes(refund.status))) {
      const charge = validateCaptureCharge(await reader.retrieveCharge(capture.data.chargeId), capture.data);
      if (!charge) return signal("provider_mismatch", refundId);
      moneyRefunded = charge.refunded || charge.amount_refunded > 0;
    }
  } catch {
    // Unknown provider outcomes are retained for review, never converted to success.
    return signal("provider_unavailable", refundId);
  }
  const store = createPrismaPaymentStateStore(db);
  for (const refund of refunds) {
    const tracked = await db.pendingRefund.findUnique({ where: { stripeRefundId: refund.id } });
    if (!tracked) continue;
    if (tracked.paymentIntentId !== paymentId) return signal("provider_mismatch", refund.id);
    if (["succeeded", "failed", "canceled"].includes(refund.status)) {
      const resolved = await store.resolvePendingRefund({ stripeRefundId: refund.id,
        status: refund.status === "succeeded" ? "SUCCEEDED" : "FAILED", lastError: refund.status === "succeeded" ? null : safeRefundFailure(refund.failure_reason) });
      if (resolved && refund.status !== "succeeded") pendingRefundFailedAlert(tracked, event.id, refund.id);
    }
    captureDiagnostic("tracked_refund", { eventId: event.id, refundId: refund.id, paymentId });
    return empty();
  }
  const expected = capture.data;
  const transitions = await runInventoryTransactionWithClient(db, async tx => {
    const applied: Transitions = [];
    // Replay all committed exact objects atomically, with successful siblings vetoing restoration.
    for (const refund of refunds.sort((a, b) => Number(b.status === "succeeded") - Number(a.status === "succeeded"))) {
      applied.push(...await applyExactRefund(tx, expected, refund, event.id, ["failed", "canceled"].includes(refund.status) && moneyRefunded));
    }
    return applied;
  });
  for (const refund of refunds) captureDiagnostic(refund.status, { eventId: event.id, refundId: refund.id, paymentId });
  return { ...empty(), transitions, audits: transitions.length };
}

function validateCaptureCharge(raw: unknown, capture: InvoiceCapture) {
  const charge = restorationChargeSchema.safeParse(raw);
  return charge.success && charge.data.id === capture.chargeId && charge.data.payment_intent === capture.paymentId &&
    charge.data.amount === capture.amountCents && charge.data.currency === capture.currency ? charge.data : null;
}

/** One reversible transaction owns the refund state, all seats, group state, and transition audits. */
async function applyExactRefund(tx: Prisma.TransactionClient, expected: InvoiceCapture, refund: ExactRefund, eventId: string, moneyRefunded: boolean): Promise<Transitions> {
  const current = await readCapture(tx, expected.paymentId);
  const review = async (reason: string) => { await captureReviewInTransaction(tx, expected.paymentId, reason); return []; };
  if (current.kind !== "valid" || JSON.stringify(current.data) !== JSON.stringify(expected)) return review("capture_changed");
  const order = await tx.ticketOrder.findFirst({ where: {
    id: expected.orderId, eventId: expected.eventId, stripeInvoiceId: expected.invoiceId, paymentStatus: "PAID",
    amountCents: expected.amountCents, currency: expected.currency,
    invoice: { id: expected.ticketInvoiceId, status: "PAID", amountCents: expected.amountCents, currency: expected.currency },
  }, include: { registrations: { include: { ticketType: true, groupSeat: true } } } });
  if (!order?.registrations.length || order.registrations.some(row => row.stripePaymentId !== expected.paymentId || row.eventId !== expected.eventId)) return review("capture_order_mismatch");
  if (await tx.pendingRefund.findUnique({ where: { stripeRefundId: refund.id } })) return review("refund_tracked");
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
  const cancellationAuditIds = new Set(Array.isArray(previous?.cancellationAuditIds) ? previous.cancellationAuditIds.filter((value): value is string => typeof value === "string") : []);
  const transitions: Transitions = [];
  const restoring = refund.status === "failed" || refund.status === "canceled";
  const siblings = await tx.auditLog.findMany({ where: {
    action: "invoice.capture_refund", entityType: "StripeCapture", entityId: expected.paymentId, id: { not: id },
  } });
  const siblingSucceeded = siblings.some(entry => {
    const diff = entry.diff as Prisma.JsonObject | null;
    return diff?.paymentId === expected.paymentId && diff.status === "succeeded";
  });
  // Cancellation belongs to the capture. Persist adoption even when drift or partial amounts
  // block writes, so any final exact refund can finish a deferred restoration.
  const candidates: { row: typeof order.registrations[number]; restore?: Prisma.JsonObject }[] = [];
  for (const row of order.registrations) {
    if (row.status === "CANCELLED") {
      const history = await tx.auditLog.findMany({ where: { entityType: "Registration", entityId: row.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
      const latest = history.find(entry => {
        const diff = entry.diff as Prisma.JsonObject | null;
        return typeof diff?.status === "string" && (diff.previousStatus !== diff.status || entry.action === "registration.cancel");
      });
      const restore = latest?.diff as Prisma.JsonObject | undefined;
      if (latest?.action !== "registration.external_refund" || restore?.captureId !== expected.paymentId ||
        !["CONFIRMED", "GROUP_RESERVED"].includes(String(restore.previousStatus))) continue;
      cancellationAuditIds.add(latest.id);
      applied = true;
      if (restoring) candidates.push({ row, restore });
    } else if (!restoring && ["CONFIRMED", "GROUP_RESERVED"].includes(row.status)) candidates.push({ row });
  }
  let capacityBlocked = false;
  const canWrite = !captureDrift && (restoring ? !moneyRefunded && !siblingSucceeded : refund.status === "succeeded" && refund.amount === expected.amountCents);
  if (canWrite && restoring && candidates.length) {
    // Serializable predicate reads protect against concurrent purchases; row locks also fence
    // capacity edits. Count every occupying status and active hold using the shared policy.
    await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${expected.eventId} FOR UPDATE`;
    const event = await tx.event.findUniqueOrThrow({ where: { id: expected.eventId } });
    const now = new Date();
    const rows = candidates.map(({ row }) => row);
    for (const ticketTypeId of [...new Set(rows.map(row => row.ticketTypeId))].sort()) {
      await tx.$queryRaw`SELECT "id" FROM "TicketType" WHERE "id" = ${ticketTypeId} FOR UPDATE`;
    }
    for (const { row, restore } of candidates) {
      if (row.groupSeat?.revokedAt && (row.groupSeat.claimedAt || row.groupSeat.revokedAt.toISOString() !== restore?.groupSeatRevokedAt)) capacityBlocked = true;
      const capacity = await invoiceSeatCapacity(tx, expected.eventId, event.totalCapacity, rows, row, now);
      capacityBlocked ||= capacity.ticketSoldOut || capacity.eventSoldOut;
    }
    for (const discountCodeId of new Set(rows.map(row => row.discountCodeId).filter(Boolean))) {
      try { await assertDiscountUsable(tx, { eventId: expected.eventId, discountCodeId, now, seats: rows.filter(row => row.discountCodeId === discountCodeId).length }); }
      catch (error) { if (!(error instanceof DiscountNotUsableError)) throw error; capacityBlocked = true; }
    }
  }
  if (canWrite && !capacityBlocked) {
    for (const { row, restore } of candidates) {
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
      if (!restoring) cancellationAuditIds.add(cancellation.id);
      transitions.push({ registrationId: row.id, from: row.status, to: status });
    }
    applied = !restoring && (applied || candidates.length > 0);
  }
  const diff = { paymentId: expected.paymentId, amountCents: refund.amount, status: refund.status, applied, cancellationAuditIds: [...cancellationAuditIds] };
  await tx.auditLog.upsert({ where: { id }, update: { diff }, create: {
    id, actorType: "SYSTEM", actorId: "stripe", action: "invoice.capture_refund", entityType: "StripeCapture", entityId: expected.paymentId, diff,
  } });
  if (capacityBlocked) await review("restoration_capacity");
  else if (refund.amount !== expected.amountCents && !restoring) await review("refund_requires_allocation");
  else if ((restoring || refund.status === "succeeded") && !captureDrift && !siblingSucceeded && !moneyRefunded &&
    !(refund.status === "succeeded" && ["refund_requires_allocation", "refund_identity_unknown"].includes(String(markerDiff?.reason)))) await captureReviewInTransaction(tx, expected.paymentId, refund.status === "succeeded" && order.registrations.some(row => ["CHECKED_IN", "DISPUTED"].includes(row.status)) ? "protected_seats" : null);
  return transitions;
}
