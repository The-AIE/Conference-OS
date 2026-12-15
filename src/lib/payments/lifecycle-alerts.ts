/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createLogger } from "@/lib/logger";
import type { CanonicalDispute, LiveRegistration, PendingRefundRecord } from "@/lib/registration-payment-state";

const log = createLogger("stripe-payment-lifecycle");

/** Keep the established reconciliation fields; never serialize provider errors or metadata. */
export function pendingRefundFailedAlert(pending: PendingRefundRecord, stripeEventId: string, stripeRefundId: string) {
  log.error("Pending refund resolved: FAILED — manual reconciliation required", undefined, {
    code: "ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED", stripeEventId, stripeRefundId,
    subjectKind: pending.subjectKind, subjectId: pending.subjectId, eventId: pending.eventId,
    failureReason: "refund_failed",
  });
}

export function disputeOpenedAlert(stripeEventId: string, paymentIntentId: string, dispute: CanonicalDispute, registrations: LiveRegistration[]) {
  log.error("Stripe dispute opened — registration frozen, not cancelled", undefined, {
    code: "PAY_DISPUTE", stripeEventId, paymentIntentId, disputeId: dispute.id,
    disputeStatus: dispute.status, registrationIds: registrations.map(row => row.id),
  });
}
