/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { latestRegistrationTransitions } from "@/lib/registrations/transition-history";
import { canRestoreGroupSeat } from "@/lib/registrations/group-seat-state";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { occupyingInventoryWhere } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { assertDiscountUsable, DiscountNotUsableError } from "@/lib/discount-usage";
import { invoiceDueDateHoldsEnabled } from "@/lib/ticketing/invoice-due-holds";
import { captureSchema, type InvoiceCapture } from "./invoice-capture-evidence";
import type { PaymentLifecycleResult } from "@/lib/registration-payment-state";
import { refundStateId, refundStateSchema, sameCapture, type RefundObservation } from "./invoice-refund-outcome";

const invalid = () => new Error("Invoice restoration evidence invalid");
const cancellationSchema = z.object({
  captureId: z.string().optional(), stripePaymentId: z.string().optional(), eventId: z.string(), stripeRefundId: z.string(),
  previousStatus: z.enum(["CONFIRMED", "GROUP_RESERVED"]), status: z.literal("CANCELLED"),
  groupOrderCancellationVersion: z.string().optional(),
  groupSeatRevokedAt: z.string().datetime().optional(), groupOrderWasActive: z.boolean().optional(),
});
type Review = "restoration_evidence" | "restoration_capacity" | "restoration_dispute" | "restoration_refund_remaining";

/** No restoration eligibility reads or writes: malformed optional evidence cannot reject a refund. */
export async function recordRestorationReview(tx: Prisma.TransactionClient, capture: InvoiceCapture,
  outcomeId: string | null, refund: RefundObservation) {
  const seats = await tx.registration.findMany({ where: { ticketOrderId: capture.orderId },
    select: { id: true, status: true }, orderBy: { id: "asc" } });
  const history = await latestRegistrationTransitions(tx, seats.map(row => row.id));
  const evidence = await tx.auditLog.findMany({ where: { entityType: "TicketInvoice", entityId: capture.ticketInvoiceId,
    action: { in: ["invoice.refund_state", "invoice.refund_dispute_veto", "invoice.refund_restoration"] } }, select: { id: true, action: true, diff: true } });
  const claim = evidence.find(row => row.id === `invoice-refund-restoration:${outcomeId}` && row.action === "invoice.refund_restoration");
  const claimed = refundStateSchema.extend({ outcomeId: z.string(), seatEffect: z.literal("restored"),
    registrationIds: z.array(z.string()).nonempty() }).safeParse(claim?.diff);
  if (claimed.success && sameCapture(claimed.data, capture) && claimed.data.outcomeId === outcomeId &&
    claimed.data.refundId === refund.id && claimed.data.refundAmountCents === refund.amount && claimed.data.status === refund.status &&
    `${refundStateId(refund.id)}:${claimed.data.revision}` === outcomeId) return;
  const states = evidence.flatMap(row => {
    const parsed = refundStateSchema.safeParse(row.diff);
    return row.action === "invoice.refund_state" && parsed.success && sameCapture(parsed.data, capture) ? [parsed.data] : [];
  });
  const state = states.find(row => `${refundStateId(row.refundId)}:${row.revision}` === outcomeId);
  const id = `invoice-restoration-review:${outcomeId ?? `missing:${refund.id}`}`;
  await tx.auditLog.upsert({ where: { id }, update: {}, create: {
    id, actorType: "SYSTEM", actorId: "stripe", action: "invoice.refund_restoration_review", entityType: "TicketInvoice",
    entityId: capture.ticketInvoiceId, diff: { ...capture, refundId: refund.id, refundAmountCents: refund.amount,
      status: refund.status, revision: state?.revision ?? null, outcomeId, reason: "restoration_evidence", disposition: "manual_review",
      inventory: "unproven", registrationIds: seats.map(row => row.id), seats, cancellationEvidence: history, refundStates: states,
      disputeVetoIds: evidence.filter(row => row.action === "invoice.refund_dispute_veto").map(row => row.id),
    },
  } });
}

/** Consumes immutable outcomes, never rewrites them. All effects use the caller's transaction. */
export async function restoreInvoiceSeats(tx: Prisma.TransactionClient, capture: InvoiceCapture, outcomeId: string | null, observedStatus: string, refundIds: readonly string[]): Promise<PaymentLifecycleResult["transitions"]> {
  if (!invoiceDueDateHoldsEnabled() || !outcomeId || !["succeeded", "failed", "canceled"].includes(observedStatus)) return [];
  const rows = await tx.auditLog.findMany({ where: { entityType: "TicketInvoice", entityId: capture.ticketInvoiceId, OR: [
    { action: { in: ["invoice.refund_state", "invoice.refund_total", "invoice.refund_dispute_veto"] } },
    { action: "invoice.refund_outcome", OR: [{ id: outcomeId }, { diff: { path: ["status"], equals: "succeeded" } }] },
    { action: "invoice.refund_restoration_review" },
    { action: "invoice.refund_restoration", id: `invoice-refund-restoration:${outcomeId}` },
  ] }, select: { id: true, action: true, diff: true } });
  const outcome = rows.find(row => row.id === outcomeId && row.action === "invoice.refund_outcome");
  if (!outcome) throw invalid();
  const exact = refundStateSchema.parse(outcome.diff);
  if (!sameCapture(exact, capture) || exact.status !== observedStatus) return [];
  const states = rows.filter(row => row.action === "invoice.refund_state").map(row => {
    const state = refundStateSchema.parse(row.diff);
    if (!sameCapture(state, capture) || row.id !== refundStateId(state.refundId)) throw invalid();
    return state;
  });
  const current = states.find(state => state.refundId === exact.refundId);
  // An old receipt cannot consume a later revision, even if a provider read was delayed.
  if (!current || current.revision !== exact.revision || current.status !== exact.status) return [];
  const claimId = `invoice-refund-restoration:${outcomeId}`;
  const claim = rows.find(row => row.id === claimId && row.action === "invoice.refund_restoration");
  if (claim) {
    const claimed = refundStateSchema.extend({ outcomeId: z.literal(outcomeId), seatEffect: z.literal("restored"),
      registrationIds: z.array(z.string()).nonempty() }).parse(claim.diff);
    if (!sameCapture(claimed, capture) || claimed.refundId !== exact.refundId || claimed.revision !== exact.revision ||
      claimed.status !== exact.status || claimed.refundAmountCents !== exact.refundAmountCents) throw invalid();
    return [];
  }
  // A manual disposition is final for this exact outcome, including on event replay.
  if (rows.some(row => row.id === `invoice-restoration-review:${outcomeId}` && row.action === "invoice.refund_restoration_review")) return [];
  const restoring = exact.status === "failed" || exact.status === "canceled";
  const seats = await tx.registration.findMany({ where: { ticketOrderId: capture.orderId }, orderBy: { id: "asc" },
    include: { groupSeat: { include: { groupOrder: true } } } });
  if (!seats.some(row => row.status === "CANCELLED")) return [];
  // Latest-per-seat selection bounds returned history and excludes unrelated/subject payloads.
  const history = await latestRegistrationTransitions(tx, seats.map(row => row.id));
  const review = async (reason: Review) => {
    const id = `invoice-restoration-review:${outcomeId}`;
    await tx.auditLog.upsert({ where: { id }, update: {}, create: {
      id, actorType: "SYSTEM", actorId: "stripe", action: "invoice.refund_restoration_review", entityType: "TicketInvoice",
      entityId: capture.ticketInvoiceId, diff: { ...exact, outcomeId, reason, disposition: "manual_review", registrationIds: seats.map(row => row.id),
        inventory: "closed", cancellationEvidence: history, refundStates: states },
    } });
  };
  if (seats.some(row => row.eventId !== capture.eventId || row.stripePaymentId !== capture.paymentId)) {
    if (restoring) await review("restoration_evidence");
    return [];
  }
  const latest = new Map(history.map(entry => [entry.entityId, entry]));
  const successes = rows.filter(row => row.action === "invoice.refund_outcome").map(row => {
    const state = refundStateSchema.parse(row.diff);
    if (!sameCapture(state, capture) || row.id !== `${refundStateId(state.refundId)}:${state.revision}`) throw invalid();
    return state;
  }).filter(state => state.status === "succeeded");
  const candidates: { row: typeof seats[number]; auditId: string; cancellation: z.infer<typeof cancellationSchema> }[] = [];
  // CHECKED_IN predecessors are deliberately absent from cancellationSchema:
  // they are manual-only even when a future caller can prove provider closure.
  for (const row of seats.filter(row => row.status === "CANCELLED")) {
    const entry = latest.get(row.id), parsed = cancellationSchema.safeParse(entry?.diff);
    if (entry?.action !== "registration.external_refund" || !parsed.success) continue;
    const diff = parsed.data;
    if (diff.eventId !== capture.eventId || (!diff.captureId && !diff.stripePaymentId) ||
      (diff.captureId && diff.captureId !== capture.paymentId) || (diff.stripePaymentId && diff.stripePaymentId !== capture.paymentId) ||
      !successes.some(state => state.refundId === diff.stripeRefundId)) continue;
    candidates.push({ row, auditId: entry.id, cancellation: diff });
  }
  // Adoption is independent of which sibling first cancelled the seat, and changes no inventory.
  for (const { row, auditId, cancellation } of candidates) {
    const id = `invoice-refund-cancellation:${auditId}`;
    const ownership = await tx.auditLog.upsert({ where: { id }, update: {}, create: {
      id, actorType: "SYSTEM", actorId: "stripe", action: "invoice.refund_cancellation", entityType: "TicketInvoice",
      entityId: capture.ticketInvoiceId, diff: { ...capture, registrationId: row.id, cancellationAuditId: auditId,
        previousStatus: cancellation.previousStatus },
    } });
    const owned = captureSchema.extend({ registrationId: z.literal(row.id), cancellationAuditId: z.literal(auditId),
      previousStatus: z.literal(cancellation.previousStatus) }).parse(ownership.diff);
    if (ownership.action !== "invoice.refund_cancellation" || ownership.entityType !== "TicketInvoice" ||
      ownership.entityId !== capture.ticketInvoiceId || !sameCapture(owned, capture)) throw invalid();
  }
  if (!restoring) return [];
  // Until the dispute-history unit defines safe terminal outcomes, any owned dispute history vetoes.
  const [dispute] = await tx.$queryRaw<{ blocked: boolean }[]>`SELECT EXISTS (
    SELECT 1 FROM "AuditLog" WHERE "entityType" = 'Registration' AND "entityId" IN (${Prisma.join(seats.map(row => row.id))})
      AND "action" IN ('registration.dispute_opened', 'registration.dispute_closed')
      AND "diff"->>'stripePaymentId' = ${capture.paymentId}
      AND (("diff"->>'stripeChargeId') IS NULL OR "diff"->>'stripeChargeId' = ${capture.chargeId})
      AND (("diff"->>'eventId') IS NULL OR "diff"->>'eventId' = ${capture.eventId})
  ) AS "blocked"`;
  const canonicalVeto = rows.find(row => row.action === "invoice.refund_dispute_veto");
  if (canonicalVeto && (canonicalVeto.id !== `invoice-refund-dispute-veto:${capture.paymentId}` ||
    !sameCapture(canonicalVeto.diff as InvoiceCapture, capture))) throw invalid();
  if (canonicalVeto || dispute.blocked || seats.some(row => row.status === "DISPUTED")) { await review("restoration_dispute"); return []; }
  const succeededCents = states.filter(state => state.status === "succeeded").reduce((sum, state) => sum + state.refundAmountCents, 0);
  const total = rows.find(row => row.id === `invoice-refund-total:${capture.paymentId}` && row.action === "invoice.refund_total")?.diff;
  const parsedTotal = z.object({ succeededCents: z.number().int().nonnegative(), fullyRefunded: z.boolean() }).safeParse(total);
  if (!parsedTotal.success || !sameCapture(total as InvoiceCapture, capture) || parsedTotal.data.succeededCents !== succeededCents ||
    parsedTotal.data.fullyRefunded !== (succeededCents === capture.amountCents)) throw invalid();
  if (succeededCents > 0) { await review("restoration_refund_remaining"); return []; }
  // The caller must guarantee a closed identity inventory through commit; provider snapshots cannot.
  // Current terminal states, not charge aggregates or provider snapshots, establish held money.
  if (!refundIds?.length || refundIds.some(id => !states.some(state => state.refundId === id)) ||
    states.some(state => !refundIds.includes(state.refundId))) { await review("restoration_evidence"); return []; }
  const covered = new Map(successes.map(state => [state.refundId, state.refundAmountCents]));
  if (states.some(state => !["failed", "canceled"].includes(state.status)) ||
    [...covered.values()].reduce((sum, amount) => sum + amount, 0) < capture.amountCents ||
    candidates.length !== seats.filter(row => row.status === "CANCELLED").length || !candidates.length) {
    await review("restoration_evidence"); return [];
  }
  // Lock configuration rows once; serializable occupancy predicates fence concurrent purchases.
  await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${capture.eventId} FOR UPDATE`;
  const event = await tx.event.findUniqueOrThrow({ where: { id: capture.eventId }, select: { totalCapacity: true } });
  const ticketIds = [...new Set(candidates.map(({ row }) => row.ticketTypeId))].sort();
  await tx.$queryRaw`SELECT "id" FROM "TicketType" WHERE "id" IN (${Prisma.join(ticketIds)}) ORDER BY "id" FOR UPDATE`;
  const tickets = await tx.ticketType.findMany({ where: { id: { in: ticketIds }, eventId: capture.eventId }, select: { id: true, quantity: true } });
  const now = new Date();
  let blocked = tickets.length !== ticketIds.length;
  const eventOccupied = await tx.registration.count({ where: occupyingInventoryWhere({ eventId: capture.eventId }, now) });
  blocked ||= event.totalCapacity !== null && eventOccupied + candidates.length > event.totalCapacity;
  const occupancy = await tx.registration.groupBy({ by: ["ticketTypeId"],
    where: { AND: [occupyingInventoryWhere({ eventId: capture.eventId }, now), { ticketTypeId: { in: ticketIds } }] },
    _count: { _all: true } });
  const occupiedByTicket = new Map(occupancy.map(row => [row.ticketTypeId, row._count._all]));
  for (const ticket of tickets) {
    const occupied = occupiedByTicket.get(ticket.id) ?? 0;
    blocked ||= occupied + candidates.filter(({ row }) => row.ticketTypeId === ticket.id).length > ticket.quantity;
  }
  const groupIds = [...new Set(candidates.flatMap(({ row }) => row.groupSeat ? [row.groupSeat.groupOrderId] : []))].sort();
  if (groupIds.length) {
    const versions = await tx.$queryRaw<{ id: string; version: string }[]>`SELECT "id", xmin::text AS version FROM "GroupOrder" WHERE "id" IN (${Prisma.join(groupIds)}) ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "GroupSeat" WHERE "groupOrderId" IN (${Prisma.join(groupIds)}) ORDER BY "id" FOR UPDATE`;
    // Re-read after locks. A competing claim or revoke either appears here or aborts serialization.
    const groups = await tx.groupSeat.findMany({ where: { groupOrderId: { in: groupIds } }, include: { groupOrder: true } });
    for (const { row, cancellation } of candidates) {
      if (!row.groupSeat) { blocked ||= cancellation.previousStatus === "GROUP_RESERVED"; continue; }
      const seat = groups.find(seat => seat.id === row.groupSeat!.id);
      const cancellationVersion = candidates.find(item => item.row.groupSeat?.groupOrderId === row.groupSeat!.groupOrderId &&
        item.cancellation.groupOrderCancellationVersion)?.cancellation.groupOrderCancellationVersion;
      blocked ||= !seat || seat.registrationId !== row.id ||
        !canRestoreGroupSeat(seat, { ...cancellation, groupOrderCancellationVersion: cancellationVersion },
          versions.find(version => version.id === seat.groupOrderId)?.version) ||
        seat.groupOrder.eventId !== capture.eventId || seat.groupOrder.ticketOrderId !== capture.orderId ||
        seat.groupOrder.stripePaymentId !== capture.paymentId;

    }
  } else blocked ||= candidates.some(({ cancellation }) => cancellation.previousStatus === "GROUP_RESERVED");
  const discountIds = [...new Set(candidates.flatMap(({ row }) => row.discountCodeId ? [row.discountCodeId] : []))].sort();
  for (const discountCodeId of discountIds) {
    await tx.$queryRaw`SELECT "id" FROM "DiscountCode" WHERE "id" = ${discountCodeId} FOR UPDATE`;
    try {
      await assertDiscountUsable(tx, { eventId: capture.eventId, discountCodeId, now: new Date(),
        seats: candidates.filter(({ row }) => row.discountCodeId === discountCodeId).length });
    } catch (error) {
      if (!(error instanceof DiscountNotUsableError)) throw error;
      blocked = true;
    }
  }
  if (blocked) { await review("restoration_capacity"); return []; }
  for (const status of ["CONFIRMED", "GROUP_RESERVED"] as const) {
    const ids = candidates.filter(item => item.cancellation.previousStatus === status).map(({ row }) => row.id);
    if (!ids.length) continue;
    const changed = await tx.registration.updateMany({ where: { id: { in: ids }, ticketOrderId: capture.orderId,
      eventId: capture.eventId, stripePaymentId: capture.paymentId, status: "CANCELLED" }, data: { status, inventoryExpiresAt: null } });
    if (changed.count !== ids.length) throw invalid();
  }
  if (groupIds.length) {
    await tx.groupSeat.updateMany({ where: { registrationId: { in: candidates.map(({ row }) => row.id) }, groupOrderId: { in: groupIds }, claimedAt: null }, data: { revokedAt: null } });
    await tx.groupOrder.updateMany({ where: { id: { in: groupIds }, ticketOrderId: capture.orderId, paymentStatus: "PAID", status: "CANCELLED" }, data: { status: "ACTIVE" } });
  }
  await tx.auditLog.createMany({ data: candidates.map(({ row, auditId, cancellation }) => ({
    actorType: "SYSTEM", actorId: "stripe", action: "registration.refund_failed", entityType: "Registration", entityId: row.id,
    diff: { outcomeId, restoresAuditId: auditId, previousStatus: "CANCELLED", status: cancellation.previousStatus,
      eventId: capture.eventId, ticketInvoiceId: capture.ticketInvoiceId, orderId: capture.orderId },
  })) });
  await tx.auditLog.create({ data: { id: claimId, actorType: "SYSTEM", actorId: "stripe", action: "invoice.refund_restoration",
    entityType: "TicketInvoice", entityId: capture.ticketInvoiceId,
    diff: { ...exact, outcomeId, seatEffect: "restored", registrationIds: candidates.map(({ row }) => row.id) },
  } });
  for (const row of rows.filter(row => row.action === "invoice.refund_restoration_review")) {
    const diff = row.diff as Prisma.JsonObject | null;
    if (diff?.disposition !== "manual_review" || !sameCapture(diff as InvoiceCapture, capture)) continue;
    await tx.auditLog.update({ where: { id: row.id }, data: { diff: { ...diff, disposition: "resolved", resolvedByOutcomeId: outcomeId } } });
  }
  return candidates.map(({ row, cancellation }) => ({ registrationId: row.id, from: "CANCELLED", to: cancellation.previousStatus }));
}
