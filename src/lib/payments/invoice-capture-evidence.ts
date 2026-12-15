/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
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
