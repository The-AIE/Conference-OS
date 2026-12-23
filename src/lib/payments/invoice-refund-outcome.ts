/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import { captureSchema, type InvoiceCapture } from "./invoice-capture-evidence";
import { stripeObjectId } from "./stripe-object-id";

export const refundStatus = z.enum(["pending", "requires_action", "succeeded", "failed", "canceled"]);
export type RefundStatus = z.infer<typeof refundStatus>;
// Failure/cancellation is authoritative even over an earlier succeeded snapshot.
// Neither success nor a nonterminal snapshot may resurrect a failed refund ID.
const permitted: Record<RefundStatus, readonly RefundStatus[]> = {
  pending: ["requires_action", "succeeded", "failed", "canceled"],
  requires_action: ["pending", "succeeded", "failed", "canceled"],
  succeeded: ["failed", "canceled"],
  failed: [],
  canceled: [],
};
export function refundTransition(from: RefundStatus | null, to: RefundStatus): boolean {
  return from === null || permitted[from].includes(to);
}
export const refundSchema = z.object({
  id: z.string().refine(value => stripeObjectId(value, "re") === value),
  amount: z.number().int().positive().safe(), currency: z.string().regex(/^[a-z]{3}$/), status: refundStatus,
  payment_intent: z.unknown().optional(), charge: z.unknown(),
});
export type RefundObservation = z.infer<typeof refundSchema>;
export const refundStateSchema = captureSchema.extend({
  refundId: z.string().refine(value => stripeObjectId(value, "re") === value),
  refundAmountCents: z.number().int().positive().safe(), status: refundStatus,
  revision: z.number().int().positive().safe(),
  lastError: z.enum(["refund_failed", "refund_canceled"]).nullable(),
});
export function sameCapture(left: InvoiceCapture, right: InvoiceCapture): boolean {
  return (Object.keys(captureSchema.shape) as Array<keyof InvoiceCapture>).every(key => left[key] === right[key]);
}
export function validateRefund(refund: RefundObservation, capture: InvoiceCapture) {
  return stripeObjectId(refund.charge, "ch") === capture.chargeId &&
    (refund.payment_intent == null || stripeObjectId(refund.payment_intent, "pi") === capture.paymentId) &&
    refund.currency === capture.currency && refund.amount <= capture.amountCents;
}
export const refundStateId = (id: string) => `invoice-refund-state:${id}`;
