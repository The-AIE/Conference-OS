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

export async function captureReview(
  db: Db,
  invoiceId: string,
  paymentId: string,
  reason: string,
) {
  const id = captureReceiptId(invoiceId, paymentId);
  const previous = await db.auditLog.findUnique({ where: { id } });
  if (previous?.action === "invoice.payment_applied") {
    await db.auditLog.update({
      where: { id },
      data: {
        diff: {
          ...(previous.diff as Prisma.JsonObject),
          reason,
          disposition: "manual_review",
        },
      },
    });
    log.warn("Invoice capture requires manual review", { reason });
    return;
  }
  await db.auditLog.upsert({
    where: { id },
    update: {},
    create: {
      id,
      actorType: "SYSTEM",
      actorId: "stripe",
      action: "invoice.payment_reconciliation",
      entityType: "StripeInvoice",
      entityId: invoiceId,
      diff: { reason, disposition: "manual_review" },
    },
  });
  log.warn("Invoice capture requires manual review", { reason });
}

/** The primary key is the only capture lookup; row contents never reach logs. */
export async function readCapture(db: Db, paymentId: string) {
  const row = await db.auditLog.findUnique({
    where: { id: captureOwnerId(paymentId) },
  });
  if (!row) return { kind: "absent" } as const;
  const parsed = identity.safeParse(row.diff);
  if (
    row.action !== "invoice.capture_identity" ||
    row.entityType !== "StripeCapture" ||
    row.entityId !== paymentId ||
    !parsed.success
  )
    return { kind: "corrupt" } as const;
  const owner = parsed.data;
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
  const id = captureOwnerId(paymentId);
  const row = await db.auditLog.upsert({
    where: { id },
    update: {},
    create: {
      id,
      actorType: "SYSTEM",
      actorId: "stripe",
      action: "invoice.capture_identity",
      entityType: "StripeCapture",
      entityId: paymentId,
      diff: owner,
    },
  });
  const parsed = identity.safeParse(row.diff);
  return (
    row.action === "invoice.capture_identity" &&
    row.entityType === "StripeCapture" &&
    row.entityId === paymentId &&
    parsed.success &&
    Object.entries(owner).every(
      ([key, value]) => parsed.data[key as keyof CaptureOwner] === value,
    )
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
  await db.auditLog.upsert({
    where: { id },
    update: { action: "invoice.payment_applied", diff },
    create: {
      id,
      actorType: "SYSTEM",
      actorId: "stripe",
      action: "invoice.payment_applied",
      entityType: "StripeInvoice",
      entityId: owner.invoiceId,
      diff,
    },
  });
}
