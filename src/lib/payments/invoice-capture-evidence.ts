/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { createLogger } from "@/lib/logger";

const log = createLogger("invoice-capture");
const identity = z.object({
  invoiceId: z.string().min(1),
  ticketInvoiceId: z.string().min(1),
  orderId: z.string().min(1),
  eventId: z.string().min(1),
});
export type CaptureOwner = z.infer<typeof identity>;
export const captureOwnerId = (paymentId: string) =>
  `stripe-invoice-capture:${paymentId}`;
export const captureReceiptId = (invoiceId: string, paymentId: string) =>
  `stripe-invoice-reconciliation:${invoiceId}:${paymentId}`;
export function validCaptureTime(
  seconds: number | null | undefined,
): seconds is number {
  return (
    typeof seconds === "number" &&
    Number.isSafeInteger(seconds) &&
    seconds > 0 &&
    Number.isSafeInteger(seconds * 1000) &&
    seconds * 1000 <= Date.now() + 60_000
  );
}
const receiptData = identity.extend({
  amountCents: z.number().int().positive().safe(),
  currency: z.string().length(3),
  capturedAt: z.number().refine(validCaptureTime),
  stripeChargeId: z.string().min(1).nullable().optional(),
});
type Db = Pick<Prisma.TransactionClient, "auditLog">;

/** Capture records share one immutable identity envelope and explicit update policy. */
export function writeCaptureAudit(
  tx: Db, id: string | null, action: string, entityType: string, entityId: string,
  diff: Prisma.InputJsonObject, update: Prisma.AuditLogUpdateInput = {},
) {
  const data = { actorId: "stripe", action, entityType, entityId, diff };
  return id === null ? tx.auditLog.create({ data: { ...data, actorType: "SYSTEM" } }) : tx.auditLog.upsert({ where: { id }, update, create: { id, ...data, actorType: "SYSTEM" } });
}
const ownerRecord = z.object({ action: z.literal("invoice.capture_identity"),
  entityType: z.literal("StripeCapture"), entityId: z.string(), diff: identity });

export async function captureReview(db: Db, invoiceId: string, paymentId: string, reason: string) {
  const id = captureReceiptId(invoiceId, paymentId);
  const previous = await db.auditLog.findUnique({ where: { id } });
  const diff = { reason, disposition: "manual_review" };
  await writeCaptureAudit(db, id, "invoice.payment_reconciliation", "StripeInvoice", invoiceId, diff,
    previous?.action === "invoice.payment_applied" ? { diff: { ...(previous.diff as Prisma.JsonObject), ...diff } } : {});
  log.warn("Invoice capture requires manual review", { reason });
}

/** The primary key is the only capture lookup; row contents never reach logs. */
export async function readCapture(db: Db, paymentId: string) {
  const row = await db.auditLog.findUnique({
    where: { id: captureOwnerId(paymentId) },
  });
  if (!row) return { kind: "absent" } as const;
  const parsed = ownerRecord.safeParse(row);
  if (!parsed.success || parsed.data.entityId !== paymentId) return { kind: "corrupt" } as const;
  const owner = parsed.data.diff;
  const receipt = await db.auditLog.findUnique({
    where: { id: captureReceiptId(owner.invoiceId, paymentId) },
  });
  const data = receiptData.safeParse(receipt?.diff);
  if (
    !receipt ||
    receipt.action !== "invoice.payment_applied" ||
    receipt.entityType !== "StripeInvoice" ||
    receipt.entityId !== owner.invoiceId ||
    !data.success ||
    Object.entries(owner).some(
      ([key, value]) => data.data[key as keyof CaptureOwner] !== value,
    )
  ) {
    return { kind: "unapplied", owner } as const;
  }
  if ((receipt.diff as Prisma.JsonObject)?.disposition === "manual_review")
    return { kind: "review", owner, receipt: data.data } as const;
  return { kind: "applied", owner, receipt: data.data } as const;
}

export async function claimCapture(
  db: Db,
  paymentId: string,
  owner: CaptureOwner,
) {
  const row = await writeCaptureAudit(db, captureOwnerId(paymentId), "invoice.capture_identity", "StripeCapture", paymentId, owner);
  const parsed = ownerRecord.safeParse(row);
  return parsed.success && parsed.data.entityId === paymentId && Object.entries(owner).every(
    ([key, value]) => parsed.data.diff[key as keyof CaptureOwner] === value,
  );
}

export async function recordCapture(
  db: Db,
  paymentId: string,
  owner: CaptureOwner,
  amountCents: number,
  currency: string,
  capturedAt: number,
  stripeChargeId: string | null = null,
) {
  const id = captureReceiptId(owner.invoiceId, paymentId);
  const previous = await db.auditLog.findUnique({ where: { id } });
  const priorReason = (previous?.diff as Prisma.JsonObject | null)?.reason;
  const diff = {
    ...owner,
    amountCents,
    currency,
    capturedAt,
    stripeChargeId,
    ...(typeof priorReason === "string"
      ? { reconciledReason: priorReason }
      : {}),
  };
  await writeCaptureAudit(db, id, "invoice.payment_applied", "StripeInvoice", owner.invoiceId, diff,
    { action: "invoice.payment_applied", diff });
}
