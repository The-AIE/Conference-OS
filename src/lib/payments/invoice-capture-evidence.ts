/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { createLogger } from "@/lib/logger";
import { stripeObjectId } from "@/lib/registration-payment-state";

const log = createLogger("invoice-capture");
type Db = Pick<Prisma.TransactionClient, "auditLog">;
export const captureId = (paymentId: string) => `stripe-invoice-capture:${paymentId}`;
const captureSchema = z.object({
  invoiceId: z.string().min(1), ticketInvoiceId: z.string().min(1),
  orderId: z.string().min(1), eventId: z.string().min(1),
  paymentId: z.string().min(1), chargeId: z.string().min(1),
  amountCents: z.number().int().positive().safe(), currency: z.string().length(3),
  capturedAt: z.number().int().positive().safe().refine(value =>
    Number.isSafeInteger(value * 1000) && value * 1000 <= Date.now() + 60_000),
});
export type InvoiceCapture = z.infer<typeof captureSchema>;

/** Only provider identifiers and fixed classifications may leave the lifecycle boundary. */
export function captureDiagnostic(classification: string, ids: { eventId?: unknown; refundId?: unknown; paymentId?: unknown } = {}, code = "PAY_INVOICE_CAPTURE") {
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(ids)) {
    const id = stripeObjectId(value);
    if (id && /^(evt|re|pi)_[a-zA-Z0-9_]{1,200}$/.test(id)) safe[key] = id;
  }
  log.info("Payment lifecycle", { code, classification, ...safe });
}

export async function captureReview(db: Db, paymentId: string, reason: string | null, clearDrift = false) {
  const id = `invoice-capture-review:${paymentId}`;
  const prior = await db.auditLog.findUnique({ where: { id } });
  if (!reason && !prior) return;
  const previous = prior?.diff as Prisma.JsonObject | null;
  const captureDrift = !clearDrift && (reason === "capture_drift" || previous?.captureDrift === true);
  const activeReason = reason ?? (captureDrift ? "capture_drift" : null);
  const diff = activeReason ? { disposition: "manual_review", reason: activeReason, captureDrift } : { disposition: "resolved", captureDrift: false };
  await db.auditLog.upsert({ where: { id }, update: { diff }, create: {
    id, actorType: "SYSTEM", actorId: "stripe", action: "invoice.capture_review",
    entityType: "StripeCapture", entityId: paymentId, diff,
  } });
}

export async function readCapture(db: Db, paymentId: string) {
  const row = await db.auditLog.findUnique({ where: { id: captureId(paymentId) } });
  if (!row) return { kind: "absent" } as const;
  const parsed = captureSchema.safeParse(row.diff);
  if (!parsed.success || row.action !== "invoice.capture" || row.entityType !== "StripeCapture" ||
    row.entityId !== paymentId || parsed.data.paymentId !== paymentId) return { kind: "invalid" } as const;
  return { kind: "valid", data: parsed.data } as const;
}

/** Called only in the transaction that first settles the invoice. Never claims legacy PAID orders. */
export async function recordCapture(tx: Db, data: InvoiceCapture) {
  const diff = captureSchema.parse(data);
  await tx.auditLog.create({ data: {
    id: captureId(data.paymentId), actorType: "SYSTEM", actorId: "stripe", action: "invoice.capture",
    entityType: "StripeCapture", entityId: data.paymentId, diff,
  } });
  await captureReview(tx, data.paymentId, null, true);
}
