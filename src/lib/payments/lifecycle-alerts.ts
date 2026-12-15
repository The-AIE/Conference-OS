/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createLogger } from "@/lib/logger";
import type { PendingRefundRecord } from "@/lib/registration-payment-state";

const log = createLogger("stripe-payment-lifecycle");

/** Keep the established reconciliation fields; never serialize provider errors or metadata. */
export function pendingRefundFailedAlert(pending: PendingRefundRecord, stripeEventId: string, stripeRefundId: string) {
  log.error("Pending refund resolved: FAILED — manual reconciliation required", undefined, {
    code: "ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED", stripeEventId, stripeRefundId,
    subjectKind: pending.subjectKind, subjectId: pending.subjectId, eventId: pending.eventId,
    failureReason: "refund_failed",
  });
}

/** Fixed classes/codes only: messages, stacks, metadata, and arbitrary error names are private. */
export function safeLifecycleError(error: unknown) {
  const value = error && typeof error === "object" ? error as { name?: unknown; code?: unknown } : {};
  const errorName = typeof value.name === "string" && ["Error", "TypeError", "RangeError", "PrismaClientKnownRequestError", "PrismaClientUnknownRequestError", "PrismaClientValidationError", "PrismaClientInitializationError"].includes(value.name) ? value.name : "UnknownError";
  return { errorName, ...(typeof value.code === "string" && /^P[12][0-9]{3}$/.test(value.code) ? { prismaCode: value.code } : {}) };
}

export function safeRefundFailure(reason: unknown): string | null {
  if (reason == null) return null;
  return ["insufficient_funds", "lost_or_stolen_card", "expired_or_canceled_card", "charge_for_pending_refund_disputed", "declined", "merchant_request", "unknown"].includes(typeof reason === "string" ? reason : "") ? reason as string : "refund_failed";
}
