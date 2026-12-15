/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import { Prisma, type PrismaClient } from "@prisma/client";
import { createLogger } from "@/lib/logger";
import { stripeObjectId } from "@/lib/registration-payment-state";
import { isInventorySerializationFailure, runInventoryTransactionWithClient } from "@/app/(public)/events/[eventSlug]/register/inventory-core";

const log = createLogger("invoice-capture");
type Db = Pick<Prisma.TransactionClient, "auditLog">;
type ReviewDb = Db & Pick<Prisma.TransactionClient, "$executeRaw">;
/** Settlement and the historical-refund ownership decision share this payment-level lock. */
export async function lockCapturePayment(tx: Pick<Prisma.TransactionClient, "$executeRaw">, paymentId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${paymentId}, 665))`;
}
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
export function captureDiagnostic(classification: string, ids: { eventId?: unknown; refundId?: unknown; paymentId?: unknown; chargeId?: unknown; disputeId?: unknown } = {}, code = "PAY_INVOICE_CAPTURE", level: "info" | "warn" | "error" = "info", context: { amountCents?: number; liveSeatCount?: number; errorName?: string; prismaCode?: string } = {}) {
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(ids)) {
    const id = stripeObjectId(value);
    if (id && /^(evt|re|pi|ch|dp)_[a-zA-Z0-9_]{1,200}$/.test(id)) safe[key] = id;
  }
  const fields = { code, classification, ...safe, ...context };
  if (level === "error") log.error("Payment lifecycle", undefined, fields);
  else log[level]("Payment lifecycle", fields);
}

export async function captureReview(db: Pick<PrismaClient, "$transaction">, paymentId: string, reason: string | null, clearDrift = false): Promise<void> {
  await runInventoryTransactionWithClient(db, tx => captureReviewInTransaction(tx, paymentId, reason, clearDrift));
}

export async function captureReviewInTransaction(db: ReviewDb, paymentId: string, reason: string | null, clearDrift = false): Promise<void> {
  const id = `invoice-capture-review:${paymentId}`;
  const diff = JSON.stringify(reason ? { disposition: "manual_review", reason, captureDrift: !clearDrift && reason === "capture_drift" } : { disposition: "resolved", captureDrift: false });
  // ON CONFLICT reads the locked row, never an earlier application snapshot. This also protects
  // transaction clients at Read Committed; Serializable callers retry the entire transaction.
  try {
    await db.$executeRaw`
    INSERT INTO "AuditLog" ("id", "actorType", "actorId", "action", "entityType", "entityId", "diff")
    SELECT ${id}, 'SYSTEM', 'stripe', 'invoice.capture_review', 'StripeCapture', ${paymentId}, ${diff}::jsonb
    WHERE ${reason}::text IS NOT NULL OR EXISTS (SELECT 1 FROM "AuditLog" WHERE "id" = ${id})
    ON CONFLICT ("id") DO UPDATE SET "diff" = CASE
      WHEN NOT ${clearDrift} AND "AuditLog"."diff"->'captureDrift' = 'true'::jsonb
      THEN jsonb_build_object('disposition', 'manual_review', 'reason', COALESCE(${reason}::text, 'capture_drift'), 'captureDrift', true)
      WHEN ${clearDrift} AND ${reason}::text IS NULL AND "AuditLog"."diff"->>'disposition' = 'manual_review'
        AND ("AuditLog"."diff"->>'reason' IN ('refund_requires_allocation', 'refund_identity_unknown', 'restoration_capacity')
          OR EXISTS (SELECT 1 FROM "AuditLog" application WHERE application."action" = 'invoice.capture_refund'
            AND application."entityId" = ${paymentId} AND application."diff"->'applied' = 'true'::jsonb))
      THEN "AuditLog"."diff" || '{"captureDrift":false}'::jsonb
      ELSE EXCLUDED."diff" END
    `;
  } catch (error) {
    // Raw SQL reports conflicts in P2010 metadata; normalize only transaction conflicts
    // to the existing retry contract. Other database errors must fail without retry.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010" &&
      (isInventorySerializationFailure(error.meta) || isInventorySerializationFailure(error.meta?.driverAdapterError))) {
      throw new Prisma.PrismaClientKnownRequestError("Invoice capture review transaction conflict", { code: "P2034", clientVersion: error.clientVersion });
    }
    throw error;
  }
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
export async function recordCapture(tx: ReviewDb, data: InvoiceCapture) {
  const diff = captureSchema.parse(data);
  await tx.auditLog.create({ data: {
    id: captureId(data.paymentId), actorType: "SYSTEM", actorId: "stripe", action: "invoice.capture",
    entityType: "StripeCapture", entityId: data.paymentId, diff,
  } });
  await captureReviewInTransaction(tx, data.paymentId, null, true);
}
