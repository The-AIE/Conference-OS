/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma, PrismaClient, RegistrationStatus } from "@prisma/client";
import { z } from "zod";
import { runInventoryTransactionWithClient } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { latestRegistrationTransitions } from "@/lib/registrations/transition-history";
import { syncGroupSeatStatus } from "@/lib/registrations/group-seat-state";
import type { PaymentLifecycleResult } from "@/lib/registration-payment-state";
import { captureId, captureSchema, type InvoiceCapture } from "./invoice-capture-evidence";
import { sameCapture } from "./invoice-refund-outcome";
import { stripeObjectId } from "./stripe-object-id";

export const disputeSchema = z.object({
  id: z.string().refine(id => stripeObjectId(id, "dp") === id),
  amount: z.number().int().positive().safe(),
  status: z.enum(["warning_needs_response", "warning_under_review", "needs_response", "under_review", "won", "warning_closed", "lost"]),
  charge: z.unknown(), payment_intent: z.unknown().optional(),
});
type Dispute = z.infer<typeof disputeSchema>;
const stateSchema = captureSchema.extend({ disputeId: disputeSchema.shape.id, status: disputeSchema.shape.status,
  disputeAmountCents: disputeSchema.shape.amount });
const open = (status: Dispute["status"]) => !["won", "warning_closed", "lost"].includes(status);
const won = (status: Dispute["status"]) => status === "won" || status === "warning_closed";
const invalid = () => new Error("Invoice dispute evidence invalid");
const auditLogCreateData = (id: string, action: string, capture: InvoiceCapture, diff: Prisma.InputJsonObject) => ({
  id, actorType: "SYSTEM" as const, actorId: "stripe", action, entityType: "TicketInvoice", entityId: capture.ticketInvoiceId, diff,
});
const chargeSchema = z.object({ id: z.string(), payment_intent: z.unknown(), invoice: z.unknown(),
  amount: z.number().int().positive().safe(), amount_captured: z.number().int().positive().safe(),
  currency: z.string(), paid: z.literal(true), captured: z.literal(true),
  amount_refunded: z.number().int().nonnegative().safe(), refunded: z.boolean(),
});
export type InvoiceDisputeStore = ReturnType<typeof createInvoiceDisputeStore>;

/** No provider access in the transaction; every delivery records history before acknowledgement. */
export function createInvoiceDisputeStore(db: PrismaClient) {
  return {
    async apply(input: unknown, chargeInput: unknown, eventId: string): Promise<PaymentLifecycleResult | null> {
      const dispute = disputeSchema.parse(input);
      const chargeId = stripeObjectId(dispute.charge, "ch");
      const paymentId = stripeObjectId((chargeInput as { payment_intent?: unknown } | null)?.payment_intent, "pi");
      if (!stripeObjectId(eventId, "evt") || !chargeId || !paymentId || stripeObjectId(chargeInput, "ch") !== chargeId ||
        (dispute.payment_intent != null && stripeObjectId(dispute.payment_intent, "pi") !== paymentId)) throw invalid();
      return runInventoryTransactionWithClient(db, async tx => {
        const receipt = await tx.auditLog.findUnique({ where: { id: captureId(paymentId) } });
        if (!receipt) {
          const legacy = await tx.registration.findMany({ where: { stripePaymentId: paymentId }, select: { ticketOrderId: true }, take: 501 });
          if (legacy.length > 0 && legacy.length <= 500 && legacy.every(row => !row.ticketOrderId)) return null;
          throw invalid(); // Unknown or invoice-owned money must remain retryable.
        }
        const capture = captureSchema.parse(receipt.diff), charge = chargeSchema.parse(chargeInput);
        if (receipt.action !== "invoice.capture" || receipt.entityType !== "StripeCapture" || receipt.entityId !== paymentId ||
          capture.paymentId !== paymentId || capture.chargeId !== chargeId || stripeObjectId(charge.invoice, "in") !== capture.invoiceId ||
          charge.amount !== capture.amountCents || charge.amount_captured !== capture.amountCents || charge.currency !== capture.currency ||
          dispute.amount > capture.amountCents) throw invalid();
        // All funding captures serialize on the same order, including concurrent A/B closes.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${capture.orderId}, 665))`;
        const invoice = await tx.ticketInvoice.findUnique({ where: { id: capture.ticketInvoiceId }, include: { ticketOrder: true } });
        if (!invoice || invoice.ticketOrderId !== capture.orderId || invoice.ticketOrder.eventId !== capture.eventId ||
          invoice.ticketOrder.stripeInvoiceId !== capture.invoiceId || invoice.currency !== capture.currency ||
          invoice.ticketOrder.currency !== capture.currency || invoice.amountCents !== invoice.ticketOrder.amountCents ||
          invoice.status !== "PAID" || invoice.ticketOrder.paymentStatus !== "PAID") throw invalid();
        const captureRows = await tx.auditLog.findMany({ where: { action: "invoice.capture", diff: { path: ["orderId"], equals: capture.orderId } }, take: 21 });
        const captures = captureRows.map(row => {
          const value = captureSchema.parse(row.diff);
          if (row.id !== captureId(value.paymentId) || row.entityType !== "StripeCapture" || row.entityId !== value.paymentId ||
            value.orderId !== capture.orderId || value.eventId !== capture.eventId || value.ticketInvoiceId !== capture.ticketInvoiceId ||
            value.invoiceId !== capture.invoiceId || value.currency !== capture.currency) throw invalid();
          return value;
        });
        if (captures.length > 20 || new Set(captures.map(value => value.chargeId)).size !== captures.length ||
          captures.reduce((sum, value) => sum + value.amountCents, 0) !== invoice.amountCents) throw invalid();
        const historyId = `invoice-dispute-delivery:${eventId}`;
        const delivery = await tx.auditLog.findUnique({ where: { id: historyId } });
        if (delivery) {
          const prior = stateSchema.parse(delivery.diff);
          if (delivery.entityType !== "TicketInvoice" || delivery.entityId !== capture.ticketInvoiceId ||
            !["invoice.dispute_opened", "invoice.dispute_closed"].includes(delivery.action) ||
            prior.disputeId !== dispute.id || !sameCapture(prior, capture)) throw invalid();
          return { handled: true, replayed: true, transitions: [], audits: 0 };
        }
        const stateId = `invoice-dispute-state:${dispute.id}`;
        const rows = await tx.auditLog.findMany({ where: { action: "invoice.dispute_state", entityId: capture.ticketInvoiceId }, take: 101 });
        if (rows.length > 100) throw invalid();
        const states = rows.map(row => {
          const state = stateSchema.parse(row.diff);
          if (row.id !== `invoice-dispute-state:${state.disputeId}` || row.entityType !== "TicketInvoice" ||
            !captures.some(value => sameCapture(value, state))) throw invalid();
          return state;
        });
        // A foreign dispute ID cannot be silently taken over by another invoice.
        const exact = await tx.auditLog.findUnique({ where: { id: stateId } });
        const previous = states.find(value => value.disputeId === dispute.id);
        if (exact && (!previous || !sameCapture(previous, capture) || previous.disputeAmountCents !== dispute.amount)) throw invalid();
        const observed = { ...capture, disputeId: dispute.id, status: dispute.status, disputeAmountCents: dispute.amount };
        // Stale open/success snapshots cannot clear a terminal loss or reopen a won dispute.
        const next = previous && (previous.status === "lost" || (!open(previous.status) && open(dispute.status))) ? previous : observed;
        await tx.auditLog.create({ data: auditLogCreateData(historyId, open(dispute.status) ? "invoice.dispute_opened" : "invoice.dispute_closed", capture, observed) });
        await tx.auditLog.upsert({ where: { id: stateId }, update: { diff: next }, create: auditLogCreateData(stateId, "invoice.dispute_state", capture, next) });
        const current = [...states.filter(value => value.disputeId !== dispute.id), next];
        const seats = await tx.registration.findMany({ where: { ticketOrderId: capture.orderId, eventId: capture.eventId },
          select: { id: true, status: true, stripePaymentId: true, groupSeat: { include: { groupOrder: true } } },
          orderBy: { id: "asc" }, take: 501 });
        if (!seats.length || seats.length > 500 || seats.some(row => row.stripePaymentId !== null && !captures.some(value => value.paymentId === row.stripePaymentId))) throw invalid();
        const refunds = await tx.auditLog.count({ where: { entityType: "TicketInvoice", entityId: capture.ticketInvoiceId,
          action: { in: ["invoice.refund_state", "invoice.refund_dispute_veto"] } } });
        const trackedRefunds = await tx.pendingRefund.count({ where: { paymentIntentId: { in: captures.map(value => value.paymentId) } } });
        const histories = await latestRegistrationTransitions(tx, seats.map(row => row.id));
        const transitions: PaymentLifecycleResult["transitions"] = [];
        const clear = current.every(value => won(value.status));
        for (const seat of seats) {
          const latest = histories.find(row => row.entityId === seat.id);
          const prior = latest?.diff as Prisma.JsonObject | null;
          const frozenOwned = latest?.action === "registration.dispute_opened" && prior?.status === "DISPUTED" &&
            prior.eventId === capture.eventId && prior.captureId === prior.stripePaymentId &&
            captures.some(value => value.paymentId === prior.stripePaymentId);
          const safePredecessor = prior?.previousStatus === "CONFIRMED" || prior?.previousStatus === "GROUP_RESERVED";
          let target: RegistrationStatus = seat.status;
          if (current.some(value => value.status === "lost")) {
            if (["CONFIRMED", "GROUP_RESERVED", "CHECKED_IN", "DISPUTED"].includes(seat.status)) target = "CANCELLED";
          } else if (!clear) {
            if (["CONFIRMED", "GROUP_RESERVED", "CHECKED_IN"].includes(seat.status)) target = "DISPUTED";
          } else if (seat.status === "DISPUTED" && frozenOwned && safePredecessor && !refunds && !trackedRefunds && !charge.refunded && charge.amount_refunded === 0) {
            // DISPUTED retains inventory. Never reclaim cancelled inventory or a checked-in predecessor.
            target = prior!.previousStatus as RegistrationStatus;
          }
          if (target === seat.status) {
            if (target === "CANCELLED" && next.status === "lost") await syncGroupSeatStatus(tx, seat.id, target);
            continue;
          }
          const restoring = target === "CONFIRMED" || target === "GROUP_RESERVED";
          if (restoring) {
            const group = seat.groupSeat;
            if (group && (group.groupOrder.status !== "ACTIVE" || group.groupOrder.paymentStatus !== "PAID" ||
              (group.revokedAt && group.revokedAt.toISOString() !== prior?.groupSeatRevokedAt))) continue;
          }
          await tx.registration.update({ where: { id: seat.id }, data: { status: target } });
          const groupEvidence = await syncGroupSeatStatus(tx, seat.id, target, restoring ? prior! : undefined);
          await tx.auditLog.create({ data: { actorType: "SYSTEM", actorId: "stripe", entityType: "Registration", entityId: seat.id,
            action: target === "DISPUTED" ? "registration.dispute_opened" : "registration.dispute_closed",
            diff: { ...capture, captureId: capture.paymentId, stripePaymentId: capture.paymentId, stripeChargeId: capture.chargeId, stripeDisputeId: dispute.id,
              previousStatus: seat.status, status: target, ...groupEvidence } } });
          transitions.push({ registrationId: seat.id, from: seat.status, to: target });
        }
        if (clear && seats.some(seat => ["CANCELLED", "DISPUTED"].includes(seat.status) && !transitions.some(row => row.registrationId === seat.id))) {
          const id = `invoice-dispute-review:${historyId}`;
          await tx.auditLog.create({ data: auditLogCreateData(id, "invoice.dispute_review", capture, { ticketInvoiceId: capture.ticketInvoiceId,
            orderId: capture.orderId, eventId: capture.eventId, disposition: "manual_review",
            reason: "dispute_restoration_blocked", registrationIds: seats.map(row => row.id), historyId }) });
        }
        return { handled: true, replayed: false, transitions, audits: 1 };
      });
    },
  };
}
