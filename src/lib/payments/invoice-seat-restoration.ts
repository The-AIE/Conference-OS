/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { latestRegistrationTransitions } from "@/lib/registrations/transition-history";
import type { InvoiceCapture } from "./invoice-capture-evidence";
import { refundStateId, refundStateSchema, sameCapture, type RefundObservation } from "./invoice-refund-outcome";

export const restorationClaimSchema = refundStateSchema.extend({ outcomeId: z.string(), seatEffect: z.literal("restored"),
  registrationIds: z.array(z.string()).nonempty() }).refine(value => value.outcomeId === `${refundStateId(value.refundId)}:${value.revision}`);
const reviewEvidenceSchema = z.object({
  inventory: z.enum(["unproven", "closed"]),
  seats: z.array(z.object({ id: z.string(), status: z.string() })).nonempty(),
  cancellationEvidence: z.array(z.object({ id: z.string(), action: z.string(), entityId: z.string(), diff: z.unknown().pipe(z.json()) })),
  refundStates: z.array(refundStateSchema), disputeVetoIds: z.array(z.string()),
});
/** One complete, terminal disposition per exact outcome. Only explicit resolution may change it. */
export async function writeRestorationReview(tx: Prisma.TransactionClient, exact: z.infer<typeof refundStateSchema>,
  outcomeId: string, reason: string, input: z.input<typeof reviewEvidenceSchema>) {
  const evidence = reviewEvidenceSchema.parse(input);
  if (outcomeId !== `${refundStateId(exact.refundId)}:${exact.revision}`) throw new Error("Restoration review identity invalid");
  const disputes = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM (
    SELECT "id", row_number() OVER (PARTITION BY "entityId" ORDER BY "createdAt" DESC, "id" DESC) AS n
    FROM "AuditLog" WHERE "entityType" = 'Registration' AND "entityId" IN (${Prisma.join(evidence.seats.map(row => row.id))})
      AND "action" IN ('registration.dispute_opened', 'registration.dispute_closed')
      -- Exclude group-only cancellation audits (which omit status) so they do not mask a seat's prior dispute audit.
      AND NOT (NOT ("diff" ? 'status') AND "diff"->'groupOrderCancelled' = 'true'::jsonb)
      AND "diff"->>'stripePaymentId' = ${exact.paymentId}
      AND ("diff"->>'stripeChargeId' IS NULL OR "diff"->>'stripeChargeId' = ${exact.chargeId})
      AND ("diff"->>'eventId' IS NULL OR "diff"->>'eventId' = ${exact.eventId})
  ) owned WHERE n = 1`;
  const id = `invoice-restoration-review:${outcomeId}`;
  await tx.auditLog.upsert({ where: { id }, update: {}, create: {
    id, actorType: "SYSTEM", actorId: "stripe", action: "invoice.refund_restoration_review", entityType: "TicketInvoice",
    entityId: exact.ticketInvoiceId, diff: { ...exact, outcomeId, reason, disposition: "manual_review",
      ...evidence, disputeVetoIds: [...evidence.disputeVetoIds, ...disputes.map(row => row.id)], registrationIds: evidence.seats.map(row => row.id) },
  } });
}

/** Runs after the immutable observation commits. Optional evidence never authorizes restoration. */
export async function recordRestorationReview(tx: Prisma.TransactionClient, capture: InvoiceCapture,
  outcomeId: string | null, refund: RefundObservation) {
  if (!outcomeId) return;
  const terminal = await tx.auditLog.findUnique({ where: { id: `invoice-restoration-review:${outcomeId}` } });
  if (terminal?.action === "invoice.refund_restoration_review" && terminal.entityType === "TicketInvoice" &&
    terminal.entityId === capture.ticketInvoiceId) return;
  const seats = await tx.registration.findMany({ where: { ticketOrderId: capture.orderId, eventId: capture.eventId,
    stripePaymentId: capture.paymentId }, select: { id: true, status: true }, orderBy: { id: "asc" } });
  if (!seats.some(row => row.status === "CANCELLED")) return;
  const evidence = await tx.auditLog.findMany({ where: { entityType: "TicketInvoice", entityId: capture.ticketInvoiceId, OR: [
    { action: { in: ["invoice.refund_state", "invoice.refund_dispute_veto"] } },
    { action: "invoice.refund_outcome", id: outcomeId },
    { action: "invoice.refund_restoration", id: `invoice-refund-restoration:${outcomeId}` },
  ] }, select: { id: true, action: true, diff: true } });
  const states = evidence.flatMap(row => {
    const parsed = refundStateSchema.safeParse(row.diff);
    return row.action === "invoice.refund_state" && parsed.success && sameCapture(parsed.data, capture) &&
      row.id === refundStateId(parsed.data.refundId) ? [parsed.data] : [];
  });
  const outcome = refundStateSchema.safeParse(evidence.find(row => row.id === outcomeId && row.action === "invoice.refund_outcome")?.diff);
  // Pre-outcome ledgers can supply an exact revision, but absent identity creates no organizer task.
  const exact = outcome.success ? outcome.data : states.find(row => `${refundStateId(row.refundId)}:${row.revision}` === outcomeId);
  if (!exact || !sameCapture(exact, capture) || exact.refundId !== refund.id || exact.status !== refund.status ||
    exact.refundAmountCents !== refund.amount || `${refundStateId(exact.refundId)}:${exact.revision}` !== outcomeId) return;
  const claimed = restorationClaimSchema.safeParse(evidence.find(row => row.id === `invoice-refund-restoration:${outcomeId}` &&
    row.action === "invoice.refund_restoration")?.diff);
  if (claimed.success && sameCapture(claimed.data, capture) && claimed.data.outcomeId === outcomeId &&
    claimed.data.refundAmountCents === exact.refundAmountCents && claimed.data.status === exact.status) return;
  await writeRestorationReview(tx, exact, outcomeId, "restoration_evidence", { inventory: "unproven", seats,
    cancellationEvidence: await latestRegistrationTransitions(tx, seats.map(row => row.id)), refundStates: states,
    disputeVetoIds: evidence.filter(row => row.action === "invoice.refund_dispute_veto").map(row => row.id),
  });
}
