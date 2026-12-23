/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { AuditLog, Prisma, PrismaClient, RegistrationStatus } from "@prisma/client";
import { z } from "zod";
import { normalizeDisputeCharge, disputeChargeSchema, legacyRestorationEvidence } from "./dispute-charge";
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
  type OwnershipClient = Pick<Prisma.TransactionClient, "auditLog" | "registration" | "ticketOrder" | "groupOrder">;
  async function assertInvoiceOwnership(client: OwnershipClient, paymentId: string, invoiceId: string | null, capture: InvoiceCapture | null) {
    if (invoiceId === null) return; // Preserve genuinely absent legacy invoice evidence.
    if (capture && capture.invoiceId !== invoiceId) throw invalid();
    // Negative existence queries cover every linked order, independently of the
    // bounded seat sample used for routing. SQL nulls are explicit disagreements.
    const mismatch = await client.ticketOrder.findFirst({ where: {
      AND: [{ OR: [{ registrations: { some: { stripePaymentId: paymentId } } },
        { groupOrder: { stripePaymentId: paymentId } }, ...(capture ? [{ id: capture.orderId }] : [])] },
      { OR: [{ stripeInvoiceId: null }, { stripeInvoiceId: { not: invoiceId } }] }],
    }, select: { id: true } });
    if (mismatch) throw invalid();
    const orphan = await client.registration.findFirst({ where: { stripePaymentId: paymentId, ticketOrderId: null }, select: { id: true } });
    const orphanGroup = await client.groupOrder.findFirst({ where: { stripePaymentId: paymentId, ticketOrderId: null }, select: { id: true } });
    if (orphan || orphanGroup) throw invalid();
  }
  async function ownership(client: OwnershipClient, paymentId: string, invoiceId: string | null = null) {
    if (!stripeObjectId(paymentId, "pi")) throw invalid();
    const capture = await captureFor(client, paymentId);
    await assertInvoiceOwnership(client, paymentId, invoiceId, capture);
    if (capture) return { kind: "capture" as const, capture };
    const legacy = await client.registration.findMany({ where: { stripePaymentId: paymentId }, select: { ticketOrderId: true, ticketOrder: { select: { stripeInvoiceId: true } } }, take: 501 });
    if (invoiceId) {
      // An over-bound legacy sample cannot prove ownership, but it is not a
      // contradiction either: fall through to "unknown" so the delivery records
      // a durable unknown-ownership review instead of failing and retrying forever.
      if (!legacy.length) {
        const orders = await client.ticketOrder.findMany({ where: { stripeInvoiceId: invoiceId }, select: { id: true }, take: 2 });
        if (orders.length !== 1) throw invalid();
      }
    }
    return { kind: legacy.length > 0 && legacy.length <= 500 ? "legacy" as const : "unknown" as const, capture: null };
  }
  async function review(tx: Prisma.TransactionClient, id: string, disputeId: string, chargeId: string | null,
    paymentId: string | null, reason: "dispute_ownership_unknown" | "restoration_evidence", previous: boolean): Promise<PaymentLifecycleResult> {
    const data = { ...auditLogCreateData(id, "invoice.dispute_review", disputeId, {
      reason, disposition: "manual_review", disputeId, chargeId, paymentId,
    }), entityType: "StripeDispute" };
    const row = await tx.auditLog.upsert({ where: { id }, update: {}, create: data });
    if (row.entityType !== data.entityType || row.entityId !== disputeId || row.action !== data.action) throw invalid();
    return { handled: true, replayed: !!previous, transitions: [], audits: previous ? 0 : 1 };
  }
  return {
    classify: async (paymentId: string) => (await ownership(db, paymentId)).kind,
    async apply(input: unknown, chargeInput: unknown, eventId: string, eventType: string,
      invoicePaymentsInput: unknown | ((paymentId: string) => Promise<unknown>)): Promise<PaymentLifecycleResult | null> {
      const identity = z.object({ id: disputeSchema.shape.id, charge: z.unknown().optional(), payment_intent: z.unknown().optional() }).parse(input);
      if (!["charge.dispute.created", "charge.dispute.closed"].includes(eventType) || !stripeObjectId(eventId, "evt")) throw invalid();
      const historyAction = eventType === "charge.dispute.created" ? "invoice.dispute_opened" : "invoice.dispute_closed";
      const historyId = `invoice-dispute-delivery:${eventId}`;
      const { chargeId, paymentId, invoiceId } = normalizeDisputeCharge(identity, chargeInput);
      async function replay(client: OwnershipClient, known?: AuditLog | null) {
        const delivery = known === undefined ? await client.auditLog.findUnique({ where: { id: historyId } }) : known;
        if (delivery) {
          const parsed = stateSchema.safeParse(delivery.diff);
          if (!parsed.success) throw invalid();
          const prior = parsed.data;
          if (delivery.id !== historyId || delivery.entityType !== "TicketInvoice" || delivery.entityId !== prior.ticketInvoiceId ||
            delivery.action !== historyAction || prior.disputeId !== identity.id || prior.chargeId !== chargeId || prior.paymentId !== paymentId ||
            (invoiceId !== null && invoiceId !== prior.invoiceId)) throw invalid();
          if (invoiceId !== null) {
            if (!paymentId) throw invalid();
            await assertInvoiceOwnership(client, paymentId, invoiceId, await captureFor(client, paymentId));
          }
          return { handled: true, replayed: true, transitions: [], audits: 0 } satisfies PaymentLifecycleResult;
        }
        return null;
      }
      // Optional invoice-only capability is invoked outside transactions, and only for
      // a receipt. The final transaction revalidates local ownership after the funding lock.
      let preparedCapture: InvoiceCapture | null = null;
      if (typeof invoicePaymentsInput === "function") {
        // Replay reads the delivery and its ownership evidence in one serializable snapshot,
        // so a registration moving between the mismatch and orphan checks cannot be acknowledged.
        const committed = await db.auditLog.findUnique({ where: { id: historyId } })
          ? await runInventoryTransactionWithClient(db, tx => replay(tx)) : null;
        if (committed) return committed;
        const capture = paymentId && chargeId ? await captureFor(db, paymentId) : null;
        preparedCapture = capture;
        invoicePaymentsInput = capture ? await invoicePaymentsInput(paymentId) : null;
      }
      return runInventoryTransactionWithClient(db, async tx => {
        // Read delivery and immutable review claims together; Serializable retry protects counts.
        // Reviews written before the review key moved from the event id to the dispute id stay authoritative
        // for a redelivery of that same event, so the deploy does not create a duplicate manual review.
        const legacyUnknownId = `invoice-dispute-unmapped:${eventId}`;
        const claims = preparedCapture ? null : await tx.auditLog.findMany({ where: { id: { in: [historyId,
          `invoice-dispute-unmapped:${identity.id}`, legacyUnknownId, `invoice-dispute-restoration:${identity.id}`] } }, take: 4 });
        const committed = await replay(tx, claims ? claims.find(row => row.id === historyId) ?? null : undefined);
        if (committed) return committed;
        if (preparedCapture) await assertInvoiceOwnership(tx, preparedCapture.paymentId, invoiceId, preparedCapture);
        const owned = preparedCapture ? { kind: "capture", capture: preparedCapture }
          : paymentId ? await ownership(tx, paymentId, invoiceId) : { kind: "unknown", capture: null };
        if (owned.kind === "legacy") {
          const dispute = disputeSchema.parse(input);
          if (won(dispute.status) && legacyRestorationEvidence(chargeInput, dispute.currency)) {
            return review(tx, `invoice-dispute-restoration:${identity.id}`, identity.id, chargeId, paymentId, "restoration_evidence", !!claims?.some(row => row.id === `invoice-dispute-restoration:${identity.id}`));
          }
          return null;
        }
        if (!paymentId && invoiceId) throw invalid();
        if (!owned.capture || !chargeId) {
          const id = `invoice-dispute-unmapped:${identity.id}`;
          const legacy = claims?.find(row => row.id === legacyUnknownId);
          if (legacy && !claims?.some(row => row.id === id)) {
            const diff = legacy.diff as Prisma.JsonObject | null;
            if (legacy.action !== "invoice.dispute_review" || legacy.entityType !== "TicketInvoice" || legacy.entityId !== "unmapped" ||
              !diff || typeof diff !== "object" || Array.isArray(diff) || diff.disputeId !== identity.id || diff.reason !== "dispute_ownership_unknown") throw invalid();
            return { handled: true, replayed: true, transitions: [], audits: 0 };
          }
          return review(tx, id, identity.id, chargeId, paymentId, "dispute_ownership_unknown", !!claims?.some(row => row.id === id));
        }
        const capture = owned.capture;
        // All funding captures serialize on the same order, including concurrent A/B closes.
        await lockInvoiceFunding(tx, capture.invoiceId);
        const invoice = await tx.ticketInvoice.findUnique({ where: { id: capture.ticketInvoiceId }, include: { ticketOrder: true } });
        if (!invoice) throw invalid();
        // This membership read revalidates the exact local receipt under the shared lock.
        const { captures } = await loadInvoiceCaptures(tx, capture, invoice);
        const dispute = disputeSchema.parse(input), charge = disputeChargeSchema.parse(chargeInput);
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
        // Cancellation authority is this delivery's own lost status for this dispute, and only when
        // the canonical row is not terminally won. A sibling loss is not authority. A sticky canonical
        // lost row is not authority for a later won or open delivery. A later distinct delivery whose
        // own status is lost still cancels eligible seats, including seats repaired after a blocked loss.
        const lostTransition = dispute.status === "lost" && next.disputeId === dispute.id && !won(next.status);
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
        // The reopen return still runs for a non-won delivery after terminal won, including lost.
        // It yields only to an authorized lost close, and that close excludes a terminally won row,
        // so a delivered-lost predicate cannot cancel if this return is later removed.
        if (reopen && !lostTransition) {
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
        // Seats already CANCELLED are no-ops. This delivery's lost close takes precedence over freeze.
        // Won and open deliveries do not cancel seats or groups. A sibling loss alone does not cancel.
        // Prevention freezes access too (docs/user/organizer.md), even though its own
        // delivery is recorded for manual review, so a prevented sibling keeps seats frozen.
        const siblingOpen = current.some(value => value.disputeId !== dispute.id && (effects[value.status] === "freeze" || value.status === "prevented"));
        for (const seat of seats) {
          let target: RegistrationStatus = seat.status;
          if (lostTransition) {
            if (["CONFIRMED", "GROUP_RESERVED", "CHECKED_IN", "DISPUTED"].includes(seat.status)) target = "CANCELLED";
          } else if ((!clear && !won(next.status) && (next.status !== "lost" || siblingOpen)) || (won(next.status) && siblingOpen)) {
            // Freeze while any dispute on this order is open, including a won close after a blocked open
            // delivery and a later delivery whose own canonical row is already lost.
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
        const cancelled = lostTransition ? seats.filter(seat => seat.status === "CANCELLED").map(seat => seat.id) : [];
        const groupEvidence = await syncDisputedGroupSeats(tx, [...transitions.map(row => row.registrationId), ...cancelled],
          transitions.map(row => row.registrationId), target === "DISPUTED" ? "DISPUTED" : "CANCELLED");
        const groupOnly = seats.filter(seat => !transitions.some(row => row.registrationId === seat.id) && groupEvidence.get(seat.id)?.groupOrderCancelled)
          .map(seat => ({ registrationId: seat.id, from: seat.status, to: seat.status }));
        const audited = [...transitions, ...groupOnly];
        if (audited.length) await tx.auditLog.createMany({ data: audited.map(row => ({
          actorType: "SYSTEM", actorId: "stripe", entityType: "Registration", entityId: row.registrationId,
          action: row.to === "DISPUTED" ? "registration.dispute_opened" : "registration.dispute_closed",
          diff: { ...capture, historyId, captureId: capture.paymentId, stripePaymentId: capture.paymentId, stripeChargeId: capture.chargeId, stripeDisputeId: dispute.id,
            previousStatus: row.from,
            // A group-only row records the group cancellation for a seat that was already CANCELLED.
            // It is not a seat transition, so it carries no status: refundOwnedGroupCancellations
            // selects the latest audit with status CANCELLED, and a synthetic row would otherwise
            // mask an earlier registration.external_refund and block a legitimate group restoration.
            ...(row.from === row.to ? {} : { status: row.to }), ...groupEvidence.get(row.registrationId) },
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
