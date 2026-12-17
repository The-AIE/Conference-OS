/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma, PrismaClient, RegistrationStatus } from "@prisma/client";
import { z } from "zod";
import { DisputeProblem } from "./dispute-failure";
import { paymentAuditData as auditLogCreateData, disputeReviewId } from "./payment-audit";
import { runInventoryTransactionWithClient } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { syncDisputedGroupSeats } from "@/lib/registrations/group-seat-state";
import type { PaymentLifecycleResult } from "@/lib/registration-payment-state";
import { captureId, captureSchema, type InvoiceCapture, readCapture, loadInvoiceCaptures, lockInvoiceFunding } from "./invoice-capture-evidence";
import { sameCapture } from "./invoice-refund-outcome";
import { stripeDisputeId, stripeObjectId } from "./stripe-object-id";

export const disputeSchema = z.object({
  id: z.string().refine(id => stripeDisputeId(id) === id),
  amount: z.number().int().positive().safe(), currency: captureSchema.shape.currency,
  status: z.enum(["warning_needs_response", "warning_under_review", "needs_response", "under_review", "won", "warning_closed", "lost", "appeal_needs_response", "appeal_under_review", "prevented"]),
  charge: z.unknown().optional(), payment_intent: z.unknown().optional(),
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
const invalid = () => new DisputeProblem("ownership_evidence");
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

/** Provider snapshots stay outside transactions; capture-owned deliveries commit history before acknowledgement. */
export function createInvoiceDisputeStore(db: PrismaClient) {
  async function captureFor(client: Pick<Prisma.TransactionClient, "auditLog">, paymentId: string) {
    const row = await client.auditLog.findUnique({ where: { id: captureId(paymentId) } });
    try {
      const capture = readCapture(row);
      if (capture && capture.paymentId !== paymentId) throw invalid();
      return capture;
    } catch { throw invalid(); } // Refuse local evidence without exposing its contents.
  }
  async function ownership(client: Pick<Prisma.TransactionClient, "auditLog" | "registration" | "ticketOrder">, paymentId: string, invoiceId: string | null = null) {
    if (!stripeObjectId(paymentId, "pi")) throw invalid();
    const capture = await captureFor(client, paymentId);
    if (capture) return { kind: "capture" as const, capture };
    const legacy = await client.registration.findMany({ where: { stripePaymentId: paymentId }, select: { ticketOrderId: true, ticketOrder: { select: { stripeInvoiceId: true } } }, take: 501 });
    if (invoiceId) {
      // A supplied invoice must agree with every known legacy order. Without
      // registrations, validate the local invoice claim before recording unknown
      // ownership; a group payment link can still identify a conflicting order.
      const orders = legacy.length ? legacy.map(row => row.ticketOrder) : await client.ticketOrder.findMany({
        where: { OR: [{ stripeInvoiceId: invoiceId }, { groupOrder: { stripePaymentId: paymentId } }] },
        select: { stripeInvoiceId: true }, take: 2,
      });
      if (!orders.length || (!legacy.length && orders.length !== 1) || orders.some(order => order?.stripeInvoiceId !== invoiceId)) throw invalid();
    }
    return { kind: legacy.length > 0 && legacy.length <= 500 ? "legacy" as const : "unknown" as const, capture: null };
  }
  return {
    classify: async (paymentId: string) => (await ownership(db, paymentId)).kind,
    async apply(input: unknown, chargeInput: unknown, eventId: string, eventType: string,
      invoicePaymentsInput: unknown | ((paymentId: string) => Promise<unknown>)): Promise<PaymentLifecycleResult | null> {
      const identity = z.object({ id: disputeSchema.shape.id, charge: z.unknown().optional(), payment_intent: z.unknown().optional() }).parse(input);
      if (!["charge.dispute.created", "charge.dispute.closed"].includes(eventType) || !stripeObjectId(eventId, "evt")) throw invalid();
      const historyAction = eventType === "charge.dispute.created" ? "invoice.dispute_opened" : "invoice.dispute_closed";
      const historyId = `invoice-dispute-delivery:${eventId}`;
      const chargeId = stripeObjectId(identity.charge, "ch");
      const chargeIdentity = z.object({ id: z.string(), payment_intent: z.unknown().optional(), invoice: z.unknown().optional() }).nullable().parse(chargeInput);
      // A supplied malformed identity is never evidence of missing ownership.
      for (const value of [chargeIdentity?.payment_intent, identity.payment_intent]) {
        if (value != null && !stripeObjectId(value, "pi")) throw invalid();
      }
      const invoiceId = stripeObjectId(chargeIdentity?.invoice, "in");
      if (chargeIdentity?.invoice != null && !invoiceId) throw invalid();
      const paymentId = stripeObjectId(chargeIdentity?.payment_intent, "pi")
        ?? (chargeIdentity === null ? stripeObjectId(identity.payment_intent, "pi") : null);
      if ((identity.charge != null && !chargeId) || (chargeId && chargeIdentity?.id !== chargeId) ||
        (identity.payment_intent != null && stripeObjectId(identity.payment_intent, "pi") !== paymentId)) throw invalid();
      async function replay(client: Pick<Prisma.TransactionClient, "auditLog">) {
        const delivery = await client.auditLog.findUnique({ where: { id: historyId } });
        if (delivery) {
          const parsed = stateSchema.safeParse(delivery.diff);
          if (!parsed.success) throw invalid();
          const prior = parsed.data;
          if (delivery.id !== historyId || delivery.entityType !== "TicketInvoice" || delivery.entityId !== prior.ticketInvoiceId ||
            delivery.action !== historyAction || prior.disputeId !== identity.id || prior.chargeId !== chargeId || prior.paymentId !== paymentId ||
            (invoiceId !== null && invoiceId !== prior.invoiceId)) throw invalid();
          return { handled: true, replayed: true, transitions: [], audits: 0 } satisfies PaymentLifecycleResult;
        }
        return null;
      }
      // Optional invoice-only capability is invoked outside transactions, and only for
      // a receipt. The final transaction revalidates local ownership after the funding lock.
      let preparedCapture: InvoiceCapture | null = null;
      if (typeof invoicePaymentsInput === "function") {
        const committed = await replay(db);
        if (committed) return committed;
        const capture = paymentId && chargeId ? await captureFor(db, paymentId) : null;
        preparedCapture = capture;
        invoicePaymentsInput = capture ? await invoicePaymentsInput(paymentId) : null;
      }
      return runInventoryTransactionWithClient(db, async tx => {
        const committed = await replay(tx);
        if (committed) return committed;
        // Charges-API payments with an explicit null PI and no invoice claim are legacy.
        if (chargeId && chargeIdentity?.payment_intent === null && chargeIdentity.invoice == null && identity.payment_intent == null) return null;
        const owned = preparedCapture ? { kind: "capture", capture: preparedCapture }
          : paymentId ? await ownership(tx, paymentId, invoiceId) : { kind: "unknown", capture: null };
        if (owned.kind === "legacy") return null;
        if (!paymentId && invoiceId) throw invalid();
        if (!owned.capture || !chargeId) {
          const id = `invoice-dispute-unmapped:${identity.id}`;
          const data = { ...auditLogCreateData(id, "invoice.dispute_review", identity.id, {
            reason: "dispute_ownership_unknown", disposition: "manual_review", disputeId: identity.id, chargeId, paymentId,
          }), entityType: "StripeDispute" };
          const created = await tx.auditLog.createMany({ data: [{ ...data, actorType: data.actorType }], skipDuplicates: true });
          if (!created.count) {
            const prior = await tx.auditLog.findUnique({ where: { id } });
            if (!prior || prior.entityType !== data.entityType || prior.entityId !== identity.id || prior.action !== data.action) throw invalid();
          }
          return { handled: true, replayed: created.count === 0, transitions: [], audits: created.count };
        }
        const capture = owned.capture;
        // All funding captures serialize on the same order, including concurrent A/B closes.
        await lockInvoiceFunding(tx, capture.invoiceId);
        const invoice = await tx.ticketInvoice.findUnique({ where: { id: capture.ticketInvoiceId }, include: { ticketOrder: true } });
        if (!invoice) throw invalid();
        // This membership read revalidates the exact local receipt under the shared lock.
        const { captures } = await loadInvoiceCaptures(tx, capture, invoice);
        const dispute = disputeSchema.parse(input), charge = chargeSchema.parse(chargeInput);
        if (invoicePaymentsInput == null) throw invalid();
        const [payment] = invoicePaymentsSchema.parse(invoicePaymentsInput).data;
        if (capture.chargeId !== chargeId || (invoiceId !== null && invoiceId !== capture.invoiceId) ||
          stripeObjectId(payment.invoice, "in") !== capture.invoiceId || stripeObjectId(payment.payment.payment_intent, "pi") !== paymentId ||
          payment.amount_paid !== capture.amountCents || payment.currency !== capture.currency ||
          charge.amount !== capture.amountCents || charge.amount_captured !== capture.amountCents || charge.currency !== capture.currency) throw invalid();
        const stateId = `invoice-dispute-state:${dispute.id}`;
        const rows = await tx.auditLog.findMany({ where: { action: "invoice.dispute_state", entityId: capture.ticketInvoiceId }, take: 101 });
        if (rows.length > 100) throw invalid();
        const states = rows.map(row => {
          const parsed = stateSchema.safeParse(row.diff);
          if (!parsed.success) throw invalid();
          const state = parsed.data;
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
        let audits = 1; // Newly created durable AuditLog rows attributable to this delivery; updates do not add rows.
        // A drifted lost observation is not a trusted lost close. Stop before canonical
        // writes or access effects; the linked history preserves the observed values.
        if (drift) {
          await tx.auditLog.create({ data: auditLogCreateData(disputeReviewId(historyId), "invoice.dispute_review", capture, {
            disposition: "manual_review", reason: (previous.disputeCurrency ?? previous.currency) !== dispute.currency
              ? "dispute_currency_drift" : "dispute_amount_drift", historyId,
          }) });
          return { handled: true, replayed: false, transitions: [], audits: audits + 1 };
        }
        await tx.auditLog.upsert({ where: { id: stateId }, update: { diff: next }, create: auditLogCreateData(stateId, "invoice.dispute_state", capture, next) });
        if (!previous) audits++;
        if (reopen) {
          await tx.auditLog.create({ data: auditLogCreateData(disputeReviewId(historyId), "invoice.dispute_review", capture, {
            disposition: "manual_review", reason: "dispute_terminal_reopen", historyId,
          }) });
          return { handled: true, replayed: false, transitions: [], audits: audits + 1 };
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
          return { handled: true, replayed: false, transitions: [], audits: audits + 1 };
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
        if (transitions.length) {
          // Serializable retries protect the predecessor snapshot; one write covers the batch.
          await tx.registration.updateMany({ where: { id: { in: transitions.map(row => row.registrationId) } }, data: { status: target } });
        }
        const cancelled = current.some(value => value.status === "lost") ? seats.filter(seat => seat.status === "CANCELLED").map(seat => seat.id) : [];
        const groupEvidence = await syncDisputedGroupSeats(tx, [...transitions.map(row => row.registrationId), ...cancelled],
          transitions.map(row => row.registrationId), target === "DISPUTED" ? "DISPUTED" : "CANCELLED");
        const groupOnly = seats.filter(seat => !transitions.some(row => row.registrationId === seat.id) && groupEvidence.get(seat.id)?.groupOrderCancelled)
          .map(seat => ({ registrationId: seat.id, from: seat.status, to: seat.status }));
        const audited = [...transitions, ...groupOnly];
        if (audited.length) await tx.auditLog.createMany({ data: audited.map(row => ({
          actorType: "SYSTEM", actorId: "stripe", entityType: "Registration", entityId: row.registrationId,
          action: row.to === "DISPUTED" ? "registration.dispute_opened" : "registration.dispute_closed",
          diff: { ...capture, historyId, captureId: capture.paymentId, stripePaymentId: capture.paymentId, stripeChargeId: capture.chargeId, stripeDisputeId: dispute.id,
            previousStatus: row.from, status: row.to, ...groupEvidence.get(row.registrationId) },
        })) });
        audits += audited.length;
        const blocked = seats.filter(seat => ["CANCELLED", "DISPUTED"].includes(
          transitions.find(row => row.registrationId === seat.id)?.to ?? seat.status));
        if ((clear || effects[next.status] === "review") && blocked.length) {
          const id = disputeReviewId(historyId);
          await tx.auditLog.create({ data: auditLogCreateData(id, "invoice.dispute_review", capture, { ticketInvoiceId: capture.ticketInvoiceId,
            orderId: capture.orderId, eventId: capture.eventId, disposition: "manual_review",
            reason: "dispute_restoration_blocked", registrationIds: blocked.map(row => row.id), historyId }) });
          audits++;
        }
        return { handled: true, replayed: false, transitions, audits };
      });
    },
  };
}
