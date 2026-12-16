/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma, PrismaClient, RegistrationStatus } from "@prisma/client";
import { z } from "zod";
import { paymentAuditData as auditLogCreateData, disputeReviewId } from "./payment-audit";
import { runInventoryTransactionWithClient } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { syncDisputedGroupSeats } from "@/lib/registrations/group-seat-state";
import type { PaymentLifecycleResult } from "@/lib/registration-payment-state";
import { captureId, captureSchema, readCapture, loadInvoiceCaptures, lockInvoiceFunding } from "./invoice-capture-evidence";
import { sameCapture } from "./invoice-refund-outcome";
import { stripeDisputeId, stripeObjectId } from "./stripe-object-id";

export const disputeSchema = z.object({
  id: z.string().refine(id => stripeDisputeId(id) === id),
  amount: z.number().int().positive().safe(), currency: captureSchema.shape.currency,
  status: z.enum(["warning_needs_response", "warning_under_review", "needs_response", "under_review", "won", "warning_closed", "lost", "appeal_needs_response", "appeal_under_review", "prevented"]),
  charge: z.unknown(), payment_intent: z.unknown().optional(),
});
type Dispute = z.infer<typeof disputeSchema>;
const stateSchema = captureSchema.extend({ disputeId: disputeSchema.shape.id, status: disputeSchema.shape.status,
  disputeAmountCents: disputeSchema.shape.amount, disputeCurrency: disputeSchema.shape.currency.optional() });
const effects = {
  warning_needs_response: "freeze", warning_under_review: "freeze", needs_response: "freeze", under_review: "freeze",
  appeal_needs_response: "freeze", appeal_under_review: "freeze", prevented: "review",
  won: "won", warning_closed: "won", lost: "lost",
} as const satisfies Record<Dispute["status"], "freeze" | "review" | "won" | "lost">;
const won = (status: Dispute["status"]) => effects[status] === "won";
const invalid = () => new Error("Invoice dispute evidence invalid");
const chargeSchema = z.object({ id: z.string(), payment_intent: z.unknown(), invoice: z.unknown().optional(),
  amount: z.number().int().positive().safe(), amount_captured: z.number().int().positive().safe(),
  currency: z.string(), paid: z.literal(true), captured: z.literal(true),
  amount_refunded: z.number().int().nonnegative().safe(), refunded: z.boolean(),
});
const invoicePaymentsSchema = z.object({ has_more: z.literal(false), data: z.array(z.object({
  id: z.string().refine(id => stripeObjectId(id, "inpay") === id), object: z.literal("invoice_payment"),
  invoice: z.unknown(), payment: z.object({ type: z.literal("payment_intent"), payment_intent: z.unknown() }),
  status: z.literal("paid"), amount_paid: z.number().int().positive().safe(), currency: z.string(),
})).length(1) });
export type InvoiceDisputeStore = ReturnType<typeof createInvoiceDisputeStore>;

/** No provider access in the transaction; every delivery records history before acknowledgement. */
export function createInvoiceDisputeStore(db: PrismaClient) {
  async function classify(client: Pick<Prisma.TransactionClient, "auditLog" | "registration">, paymentId: string) {
    if (!stripeObjectId(paymentId, "pi")) throw invalid();
    if (readCapture(await client.auditLog.findUnique({ where: { id: captureId(paymentId) } }))) return "capture" as const;
    const rows = await client.registration.findMany({ where: { stripePaymentId: paymentId }, select: { id: true }, take: 501 });
    return rows.length > 0 && rows.length <= 500 ? "legacy" as const : "unknown" as const;
  }
  return {
    classify: (paymentId: string) => classify(db, paymentId),
    async apply(input: unknown, chargeInput: unknown, eventId: string, eventType: string, invoicePaymentsInput: unknown): Promise<PaymentLifecycleResult | null> {
      const dispute = disputeSchema.parse(input);
      if (!["charge.dispute.created", "charge.dispute.closed"].includes(eventType)) throw invalid();
      const historyAction = eventType === "charge.dispute.created" ? "invoice.dispute_opened" : "invoice.dispute_closed";
      const chargeId = stripeObjectId(dispute.charge, "ch");
      const paymentId = stripeObjectId((chargeInput as { payment_intent?: unknown } | null)?.payment_intent, "pi");
      if (!stripeObjectId(eventId, "evt") || !chargeId || !paymentId || stripeObjectId(chargeInput, "ch") !== chargeId ||
        (dispute.payment_intent != null && stripeObjectId(dispute.payment_intent, "pi") !== paymentId)) throw invalid();
      return runInventoryTransactionWithClient(db, async tx => {
        const receipt = await tx.auditLog.findUnique({ where: { id: captureId(paymentId) } });
        if (!receipt) {
          const legacy = await tx.registration.findMany({ where: { stripePaymentId: paymentId }, select: { ticketOrderId: true }, take: 501 });
          if (legacy.length > 0 && legacy.length <= 500) return null;
          const id = `invoice-dispute-unmapped:${eventId}`;
          const prior = await tx.auditLog.findUnique({ where: { id } });
          await tx.auditLog.upsert({ where: { id }, update: {}, create: auditLogCreateData(id, "invoice.dispute_review", "unmapped", {
            reason: "dispute_ownership_unknown", disposition: "manual_review", disputeId: dispute.id, chargeId, paymentId,
          }) });
          return { handled: true, replayed: !!prior, transitions: [], audits: prior ? 0 : 1 };
        }
        const capture = captureSchema.parse(receipt.diff), charge = chargeSchema.parse(chargeInput);
        // InvoicePayment is supported by the pinned API; Charge.invoice is no longer returned.
        const [payment] = invoicePaymentsSchema.parse(invoicePaymentsInput).data;
        if (receipt.action !== "invoice.capture" || receipt.entityType !== "StripeCapture" || receipt.entityId !== paymentId ||
          capture.paymentId !== paymentId || capture.chargeId !== chargeId || (charge.invoice != null && stripeObjectId(charge.invoice, "in") !== capture.invoiceId) ||
          stripeObjectId(payment.invoice, "in") !== capture.invoiceId || stripeObjectId(payment.payment.payment_intent, "pi") !== paymentId ||
          payment.amount_paid !== capture.amountCents || payment.currency !== capture.currency ||
          charge.amount !== capture.amountCents || charge.amount_captured !== capture.amountCents || charge.currency !== capture.currency) throw invalid();
        // All funding captures serialize on the same order, including concurrent A/B closes.
        await lockInvoiceFunding(tx, capture.invoiceId);
        const invoice = await tx.ticketInvoice.findUnique({ where: { id: capture.ticketInvoiceId }, include: { ticketOrder: true } });
        if (!invoice) throw invalid();
        const { captures } = await loadInvoiceCaptures(tx, capture, invoice);
        const historyId = `invoice-dispute-delivery:${eventId}`;
        const delivery = await tx.auditLog.findUnique({ where: { id: historyId } });
        if (delivery) {
          const prior = stateSchema.parse(delivery.diff);
          if (delivery.entityType !== "TicketInvoice" || delivery.entityId !== capture.ticketInvoiceId ||
            delivery.action !== historyAction ||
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
        if (exact && (!previous || !sameCapture(previous, capture))) throw invalid();
        // Initial currency must match funding. Later drift is observation-only evidence.
        if (!previous && dispute.currency !== capture.currency) throw invalid();
        const observed = { ...capture, disputeId: dispute.id, status: dispute.status, disputeAmountCents: dispute.amount, disputeCurrency: dispute.currency };
        // Stale open/success snapshots cannot clear a terminal loss or reopen a won dispute.
        const reopen = previous && won(previous.status) && !won(dispute.status);
        const drift = previous && (previous.disputeAmountCents !== dispute.amount || (previous.disputeCurrency ?? previous.currency) !== dispute.currency);
        const next = previous && (previous.status === "lost" || won(previous.status) || drift) ? previous : observed;
        await tx.auditLog.create({ data: auditLogCreateData(historyId, historyAction, capture, observed) });
        // A drifted lost observation is not a trusted lost close. Stop before canonical
        // writes or access effects; the linked history preserves the observed values.
        if (drift) {
          await tx.auditLog.create({ data: auditLogCreateData(disputeReviewId(historyId), "invoice.dispute_review", capture, {
            disposition: "manual_review", reason: (previous.disputeCurrency ?? previous.currency) !== dispute.currency
              ? "dispute_currency_drift" : "dispute_amount_drift", historyId,
          }) });
          return { handled: true, replayed: false, transitions: [], audits: 1 };
        }
        await tx.auditLog.upsert({ where: { id: stateId }, update: { diff: next }, create: auditLogCreateData(stateId, "invoice.dispute_state", capture, next) });
        if (reopen) {
          await tx.auditLog.create({ data: auditLogCreateData(disputeReviewId(historyId), "invoice.dispute_review", capture, {
            disposition: "manual_review", reason: "dispute_terminal_reopen", historyId,
          }) });
          return { handled: true, replayed: false, transitions: [], audits: 1 };
        }
        // Only exact-evidence observations reach bounded seat/group cancellation below.
        const current = [...states.filter(value => value.disputeId !== dispute.id), next];
        const seats = await tx.registration.findMany({ where: { ticketOrderId: capture.orderId, eventId: capture.eventId },
          select: { id: true, status: true, stripePaymentId: true },
          orderBy: { id: "asc" }, take: 501 });
        // Capture ownership is proven above. Seat eligibility cannot erase that observation.
        if (invoice.status !== "PAID" || invoice.ticketOrder.paymentStatus !== "PAID" || !seats.length || seats.length > 500 ||
          seats.some(row => row.stripePaymentId !== null && !captures.some(value => value.paymentId === row.stripePaymentId))) {
          await tx.auditLog.create({ data: auditLogCreateData(disputeReviewId(historyId), "invoice.dispute_review", capture, {
            disposition: "manual_review", reason: "dispute_seat_effects_blocked", historyId,
          }) });
          return { handled: true, replayed: false, transitions: [], audits: 1 };
        }
        const transitions: PaymentLifecycleResult["transitions"] = [];
        const clear = current.every(value => won(value.status));
        for (const seat of seats) {
          let target: RegistrationStatus = seat.status;
          if (current.some(value => value.status === "lost")) {
            if (["CONFIRMED", "GROUP_RESERVED", "CHECKED_IN", "DISPUTED"].includes(seat.status)) target = "CANCELLED";
          } else if (!clear) {
            if (["CONFIRMED", "GROUP_RESERVED", "CHECKED_IN"].includes(seat.status)) target = "DISPUTED";
          }
          // No approved authority proves every funding capture refund-safe through commit.
          // Clean Charge snapshots and absent local refund rows cannot authorize a thaw.
          if (target === seat.status) continue;
          transitions.push({ registrationId: seat.id, from: seat.status, to: target });
        }
        const target = transitions[0]?.to;
        if (target === "DISPUTED" || target === "CANCELLED") {
          // Serializable retries protect the predecessor snapshot; one write covers the batch.
          await tx.registration.updateMany({ where: { id: { in: transitions.map(row => row.registrationId) } }, data: { status: target } });
        }
        const cancelled = next.status === "lost" ? seats.filter(seat => seat.status === "CANCELLED").map(seat => seat.id) : [];
        const groupEvidence = await syncDisputedGroupSeats(tx, [...transitions.map(row => row.registrationId), ...cancelled],
          transitions.map(row => row.registrationId), target === "DISPUTED" ? "DISPUTED" : "CANCELLED");
        if (transitions.length) await tx.auditLog.createMany({ data: transitions.map(row => ({
          actorType: "SYSTEM", actorId: "stripe", entityType: "Registration", entityId: row.registrationId,
          action: row.to === "DISPUTED" ? "registration.dispute_opened" : "registration.dispute_closed",
          diff: { ...capture, captureId: capture.paymentId, stripePaymentId: capture.paymentId, stripeChargeId: capture.chargeId, stripeDisputeId: dispute.id,
            previousStatus: row.from, status: row.to, ...groupEvidence.get(row.registrationId) },
        })) });
        const blocked = seats.filter(seat => ["CANCELLED", "DISPUTED"].includes(
          transitions.find(row => row.registrationId === seat.id)?.to ?? seat.status));
        if ((clear || effects[next.status] === "review") && blocked.length) {
          const id = disputeReviewId(historyId);
          await tx.auditLog.create({ data: auditLogCreateData(id, "invoice.dispute_review", capture, { ticketInvoiceId: capture.ticketInvoiceId,
            orderId: capture.orderId, eventId: capture.eventId, disposition: "manual_review",
            reason: "dispute_restoration_blocked", registrationIds: blocked.map(row => row.id), historyId }) });
        }
        return { handled: true, replayed: false, transitions, audits: 1 };
      });
    },
  };
}
