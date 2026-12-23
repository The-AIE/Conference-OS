/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { DisputeProblem } from "@/lib/payments/dispute-failure";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { stripeObjectId } from "./stripe-object-id";

const providerId = (prefix: "in" | "pi" | "ch") => z.string().refine(value => stripeObjectId(value, prefix) === value);
export const captureSchema = z.object({
  invoiceId: providerId("in"), paymentId: providerId("pi"), chargeId: providerId("ch"),
  ticketInvoiceId: z.string().min(1), orderId: z.string().min(1), eventId: z.string().min(1),
  amountCents: z.number().int().nonnegative().safe(), currency: z.string().regex(/^[a-z]{3}$/),
  capturedAt: z.number().int().positive().safe().refine(value =>
    Number.isSafeInteger(value * 1000) && value * 1000 <= Date.now() + 60_000),
});
export type InvoiceCapture = z.infer<typeof captureSchema>;
export type CaptureReviewReason = "capture_drift" | "capture_evidence_missing" | "capture_identity" | "capture_invalid" | "invoice_seats_not_pending";
export const captureId = (paymentId: string) => `stripe-invoice-capture:${paymentId}`;

/** Only the successful settlement transaction can create ownership. */
export async function recordCapture(tx: Prisma.TransactionClient, evidence: InvoiceCapture) {
  const diff = captureSchema.parse(evidence);
  await tx.auditLog.create({ data: {
    id: captureId(diff.paymentId), actorType: "SYSTEM", actorId: "stripe", action: "invoice.capture",
    entityType: "StripeCapture", entityId: diff.paymentId, diff,
  } });
}

/** Immutable first review: a concurrent delivery cannot clear drift or replace its evidence. */
export async function recordCaptureReview(tx: Prisma.TransactionClient, ticketInvoiceId: string,
  paymentId: string | null, reason: CaptureReviewReason, evidence: Prisma.InputJsonObject) {
  const id = `invoice-capture-review:${paymentId ?? ticketInvoiceId}`;
  await tx.auditLog.upsert({ where: { id }, update: {}, create: {
    id, actorType: "SYSTEM", actorId: "stripe", action: "invoice.capture_review",
    entityType: "TicketInvoice", entityId: ticketInvoiceId,
    diff: { ...evidence, disposition: "manual_review", reason },
  } });
}

/** All invoice funding writes lock the Stripe invoice ID with namespace 665.
 * Provider reads precede the transaction; local ownership is revalidated after locking.
 */
export async function lockInvoiceFunding(tx: Prisma.TransactionClient, invoiceId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${invoiceId}, 665))`;
}

export function readCapture(row: { id: string; action: string; entityType: string; entityId: string; diff: unknown } | null) {
  if (!row) return null;
  const value = captureSchema.parse(row.diff);
  if (row.id !== captureId(value.paymentId) || row.action !== "invoice.capture" ||
    row.entityType !== "StripeCapture" || row.entityId !== value.paymentId) throw new DisputeProblem("ownership_evidence");
  return value;
}

/** Shared bounded funding inventory for refund and dispute observations. */
export async function loadInvoiceCaptures(tx: Prisma.TransactionClient, capture: InvoiceCapture,
  invoice: { amountCents: number; currency: string; ticketOrderId: string; ticketOrder: { eventId: string; stripeInvoiceId: string | null; amountCents: number; currency: string } }, includeRefunds = false) {
  const invalid = () => new DisputeProblem("ownership_evidence");
  if (invoice.ticketOrderId !== capture.orderId || invoice.ticketOrder.eventId !== capture.eventId ||
    invoice.ticketOrder.stripeInvoiceId !== capture.invoiceId || invoice.currency !== capture.currency ||
    invoice.ticketOrder.currency !== capture.currency || invoice.amountCents !== invoice.ticketOrder.amountCents) throw invalid();
  const captureWhere = { action: "invoice.capture", diff: { path: ["orderId"], equals: capture.orderId } };
  const rows = await tx.auditLog.findMany({ where: includeRefunds ? { OR: [captureWhere,
    { action: "invoice.refund_state", entityId: capture.ticketInvoiceId }] } : captureWhere, take: includeRefunds ? 121 : 21 });
  const refundStates = includeRefunds ? rows.filter(row => row.action === "invoice.refund_state") : [];
  if (refundStates.length > 100) throw invalid();
  const captures = rows.filter(row => !refundStates.includes(row)).map(row => {
    let value: InvoiceCapture;
    try { value = readCapture(row)!; } catch {
      // Stored sibling corruption is local ownership evidence, not provider shape.
      throw invalid();
    }
    if (value.orderId !== capture.orderId || value.ticketInvoiceId !== capture.ticketInvoiceId ||
      value.eventId !== capture.eventId || value.invoiceId !== capture.invoiceId || value.currency !== capture.currency) throw invalid();
    return value;
  });
  if (!captures.length || captures.length > 20 || new Set(captures.map(value => value.chargeId)).size !== captures.length ||
    !captures.some(value => value.paymentId === capture.paymentId && value.chargeId === capture.chargeId && value.amountCents === capture.amountCents && value.capturedAt === capture.capturedAt) ||
    captures.reduce((sum, value) => sum + value.amountCents, 0) !== invoice.amountCents) throw invalid();
  return { captures, refundStates };
}
