/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { runInventoryTransactionWithClient } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { captureId, captureSchema, type InvoiceCapture } from "./invoice-capture-evidence";
import { refundSchema, refundStateId, refundStateSchema, refundTransition, sameCapture, validateRefund, type RefundObservation } from "./invoice-refund-outcome";
import type { PendingRefundRecord, PaymentLifecycleResult } from "@/lib/registration-payment-state";
import { invoiceDueDateHoldsEnabled } from "@/lib/ticketing/invoice-due-holds";
import { recordRestorationReview, restoreInvoiceSeats } from "./invoice-seat-restoration";
import { stripeObjectId } from "./stripe-object-id";

export type RefundReason = "refund_identity_invalid" | "refund_capture_missing" | "refund_provider_failed" | "refund_batch_incomplete" | "refund_application_failed";
export type CaptureLookup = { capture: InvoiceCapture | null; tracked?: PendingRefundRecord; historical: boolean; candidateRegistrationIds: string[] };
export type InvoiceRefundStore = {
  findCapture(input: { paymentId: string | null; chargeId: string; refundId: string; invoiceId?: string | null }): Promise<CaptureLookup>;
  apply(capture: InvoiceCapture, refund: RefundObservation, eventId: string, evidence?: { disputed?: true }): Promise<{ applied: boolean; transitions: PaymentLifecycleResult["transitions"] }>;
  review(key: string, reason: RefundReason, capture?: InvoiceCapture, candidates?: string[]): Promise<void>;
};
const invalid = () => new Error("Invoice refund ownership invalid");
function readCapture(row: { id: string; action: string; entityType: string; entityId: string; diff: unknown } | null) {
  if (!row) return null;
  const parsed = captureSchema.safeParse(row.diff);
  if (!parsed.success || row.id !== captureId(parsed.data.paymentId) || row.action !== "invoice.capture" ||
    row.entityType !== "StripeCapture" || row.entityId !== parsed.data.paymentId) throw invalid();
  return parsed.data;
}
function auditData(id: string, action: string, entityId: string, diff: Prisma.InputJsonObject) {
  return { id, actorType: "SYSTEM" as const, actorId: "stripe", action, entityType: "TicketInvoice", entityId, diff };
}

/** The supplied client is the only database authority, including inside every helper. */
export function createInvoiceRefundStore(db: PrismaClient): InvoiceRefundStore {
  return refundStore(db);
}

/**
 * Separate closed-inventory service. The caller owns the entire refund source and
 * guarantees these identities cannot gain siblings through commit. Only isolated
 * fixtures satisfy this contract today; no Stripe/webhook caller is authorized.
 * This is not an approval protocol for an external provider.
 */
export function createClosedInventoryRefundStore(db: PrismaClient, inventory: () => readonly string[]): InvoiceRefundStore {
  return refundStore(db, inventory);
}

function refundStore(db: PrismaClient, inventory?: () => readonly string[]): InvoiceRefundStore {
  return {
    async findCapture({ paymentId, chargeId, refundId, invoiceId }) {
      const pending = await db.pendingRefund.findUnique({ where: { stripeRefundId: refundId } });
      if (paymentId && pending && pending.paymentIntentId !== paymentId) throw invalid();
      const payment = paymentId ?? pending?.paymentIntentId;
      const byPayment = payment ? await db.auditLog.findUnique({ where: { id: captureId(payment) } }) : null;
      const row = byPayment ?? await db.auditLog.findFirst({ where: { action: "invoice.capture", diff: { path: ["chargeId"], equals: chargeId } } });
      const capture = readCapture(row);
      if (capture && (capture.chargeId !== chargeId || (payment && capture.paymentId !== payment))) throw invalid();
      const candidates = payment ? await db.registration.findMany({ where: { stripePaymentId: payment },
        select: { id: true, ticketOrderId: true } }) : [];
      // PendingRefund owns rejected payments independently of the subject's first payment.
      // Invoice-owned subjects never enter aggregate historical handling.
      if (!capture && pending && paymentId) {
        const select = { id: true, eventId: true, ticketOrderId: true, stripeCheckoutSessionId: true, stripePaymentId: true };
        const subject = pending.subjectKind === "REGISTRATION" ?
          await db.registration.findUnique({ where: { id: pending.subjectId }, select }) :
          await db.groupOrder.findUnique({ where: { id: pending.subjectId }, select });
        if (!subject || subject.eventId !== pending.eventId) throw invalid();
        let rejected = !subject.ticketOrderId;
        if (subject.ticketOrderId) {
          const order = await db.ticketOrder.findUnique({ where: { id: subject.ticketOrderId },
            include: { invoice: true, registrations: { select: { stripePaymentId: true } } } });
          if (!order || order.eventId !== pending.eventId || !order.invoice) throw invalid();
          const invoicePayment = invoiceId != null && invoiceId === order.stripeInvoiceId;
          const settled = order.paymentStatus === "PAID" || order.invoice.status === "PAID";
          const accepted = order.registrations.some(row => row.stripePaymentId === paymentId);
          // A void invoice may reject settlement before capture evidence exists. A legacy
          // Checkout payment may also be rejected while invoice seats remain in flight.
          rejected = !(settled && (invoicePayment || accepted)) && (
            (!settled && order.invoice.status === "VOID" && (invoiceId == null || invoicePayment)) ||
            (invoiceId == null && !!subject.stripeCheckoutSessionId &&
              (pending.subjectKind === "REGISTRATION" || subject.stripePaymentId === paymentId))
          );
        }
        return { capture, tracked: rejected ? pending : undefined, historical: false,
          candidateRegistrationIds: candidates.map(row => row.id).sort() };
      }
      return { capture, historical: !capture && candidates.length > 0 && candidates.every(row => !row.ticketOrderId),
        candidateRegistrationIds: candidates.map(row => row.id).sort() };
    },
    async review(key, reason, capture, candidates = []) {
      const id = `invoice-refund-review:${createHash("sha256").update(key).digest("hex")}`;
      await db.auditLog.upsert({ where: { id }, update: {}, create: auditData(id, "invoice.refund_review", capture?.ticketInvoiceId ?? "unmapped", {
        reason, disposition: "manual_review", candidateRegistrationIds: candidates,
        ...(capture ? { ticketInvoiceId: capture.ticketInvoiceId, orderId: capture.orderId, eventId: capture.eventId } : {}),
      }) });
    },
    async apply(evidence, input, eventId, currentEvidence) {
      const capture = captureSchema.parse(evidence), refund = refundSchema.parse(input);
      if (!validateRefund(refund, capture) || !stripeObjectId(eventId, "evt")) throw invalid();
      return runInventoryTransactionWithClient(db, async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${capture.paymentId}, 665))`;
        const currentCapture = readCapture(await tx.auditLog.findUnique({ where: { id: captureId(capture.paymentId) } }));
        const invoice = await tx.ticketInvoice.findUnique({ where: { id: capture.ticketInvoiceId }, include: { ticketOrder: true } });
        if (!currentCapture || !sameCapture(currentCapture, capture) || !invoice || invoice.ticketOrderId !== capture.orderId ||
          invoice.ticketOrder.eventId !== capture.eventId || invoice.ticketOrder.stripeInvoiceId !== capture.invoiceId ||
          invoice.amountCents !== capture.amountCents || invoice.currency !== capture.currency) throw invalid();
        // A validated canonical charge can veto restoration, but cannot clear dispute history.
        if (invoiceDueDateHoldsEnabled() && currentEvidence?.disputed) {
          const id = `invoice-refund-dispute-veto:${capture.paymentId}`;
          await tx.auditLog.upsert({ where: { id }, update: {}, create: auditData(id, "invoice.refund_dispute_veto", capture.ticketInvoiceId, capture) });
        }
        const pending = await tx.pendingRefund.findUnique({ where: { stripeRefundId: refund.id } });
        if (pending) {
          if (pending.paymentIntentId !== capture.paymentId || pending.eventId !== capture.eventId) throw invalid();
          const owned = pending.subjectKind === "REGISTRATION" ?
            await tx.registration.findFirst({ where: { id: pending.subjectId, ticketOrderId: capture.orderId, stripePaymentId: capture.paymentId } }) :
            await tx.groupOrder.findFirst({ where: { id: pending.subjectId, ticketOrderId: capture.orderId, eventId: capture.eventId } });
          if (!owned) throw invalid();
        }
        const exact = await tx.auditLog.findUnique({ where: { id: refundStateId(refund.id) } });
        if (exact && (exact.action !== "invoice.refund_state" || exact.entityId !== capture.ticketInvoiceId)) throw invalid();
        const finish = async (outcomeId: string | null) => {
          if (!invoiceDueDateHoldsEnabled()) return [];
          if (inventory) return restoreInvoiceSeats(tx, capture, outcomeId, refund.status, inventory());
          // Production observations never enter restoration validation or capacity work.
          // Corrupt restoration-only records cannot roll back the authoritative refund.
          if (["failed", "canceled"].includes(refund.status)) {
            await recordRestorationReview(tx, capture, outcomeId, refund);
          }
          return [];
        };
        const deliveryId = `invoice-refund-delivery:${eventId}:${refund.id}`;
        const delivery = await tx.auditLog.findUnique({ where: { id: deliveryId } });
        if (delivery) {
          if (delivery.action !== "invoice.refund_delivery" || delivery.entityType !== "TicketInvoice" ||
            delivery.entityId !== capture.ticketInvoiceId) throw invalid();
          const diff = delivery.diff as Prisma.JsonObject | null;
          const transitions = await finish(typeof diff?.outcomeId === "string" ? diff.outcomeId : null);
          return { applied: false, transitions };
        }
        const rows = await tx.auditLog.findMany({ where: { action: "invoice.refund_state", entityId: capture.ticketInvoiceId } });
        const states = rows.map(row => {
          const state = refundStateSchema.parse(row.diff);
          if (row.entityType !== "TicketInvoice" || row.id !== refundStateId(state.refundId) || !sameCapture(state, capture) ||
            state.refundAmountCents > capture.amountCents) throw invalid();
          return state;
        });
        const previous = states.find(state => state.refundId === refund.id);
        if (previous && previous.refundAmountCents !== refund.amount) throw invalid();
        const recordDelivery = (outcomeId: string | null) => tx.auditLog.create({
          data: { id: deliveryId, actorType: "SYSTEM", actorId: "stripe", action: "invoice.refund_delivery",
            entityType: "TicketInvoice", entityId: capture.ticketInvoiceId, diff: { outcomeId } },
        });
        // Record even a no-op delivery so it cannot later become a new transition.
        // A tracked terminal failure vetoes stale success even when the ledger lags.
        if ((pending?.status === "FAILED" && refund.status !== "failed" && refund.status !== "canceled") ||
          !refundTransition(previous?.status ?? null, refund.status)) {
          const outcomeId = previous ? `${refundStateId(refund.id)}:${previous.revision}` : null;
          const transitions = await finish(outcomeId);
          await recordDelivery(outcomeId);
          return { applied: false, transitions };
        }
        const lastError = refund.status === "failed" ? "refund_failed" : refund.status === "canceled" ? "refund_canceled" : null;
        const next = { ...capture, refundId: refund.id, refundAmountCents: refund.amount, status: refund.status,
          revision: (previous?.revision ?? 0) + 1, lastError };
        const distinct = [...states.filter(state => state.refundId !== refund.id), next];
        const succeededCents = distinct.filter(state => state.status === "succeeded").reduce((sum, state) => sum + state.refundAmountCents, 0);
        if (!Number.isSafeInteger(succeededCents) || succeededCents > capture.amountCents) throw invalid();
        const stateId = refundStateId(refund.id);
        await tx.auditLog.upsert({ where: { id: stateId }, update: { diff: next },
          create: auditData(stateId, "invoice.refund_state", capture.ticketInvoiceId, next) });
        // Immutable observation history stays unchanged; restoration uses a separate atomic claim.
        const outcomeId = `${stateId}:${next.revision}`;
        await tx.auditLog.create({ data: { id: outcomeId, actorType: "SYSTEM", actorId: "stripe", action: "invoice.refund_outcome",
          entityType: "TicketInvoice", entityId: capture.ticketInvoiceId,
          diff: { ...next, previousStatus: previous?.status ?? null, seatEffect: "none" } } });
        await recordDelivery(outcomeId);
        const totalId = `invoice-refund-total:${capture.paymentId}`;
        const total = { ...capture, succeededCents, fullyRefunded: succeededCents === capture.amountCents };
        await tx.auditLog.upsert({ where: { id: totalId }, update: { diff: total },
          create: auditData(totalId, "invoice.refund_total", capture.ticketInvoiceId, total) });
        if (pending && ["succeeded", "failed", "canceled"].includes(refund.status)) {
          await tx.pendingRefund.update({ where: { stripeRefundId: refund.id }, data: {
            status: refund.status === "succeeded" ? "SUCCEEDED" : "FAILED", lastError, resolvedAt: new Date(),
          } });
        }
        const transitions = await finish(outcomeId);
        return { applied: true, transitions };
      });
    },
  };
}
