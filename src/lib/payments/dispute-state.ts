/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { RegistrationStatus } from '@prisma/client';
import type { PaymentAuditRecord } from '@/lib/registration-payment-state';

/** Evaluate every per-seat dispute inside the same transaction as the status/audit write. */
export function disputeTransition(status: RegistrationStatus, audit: PaymentAuditRecord, history: PaymentAuditRecord[]) {
  const id = audit.diff.stripeDisputeId;
  const opened = history.filter(row => row.action === 'registration.dispute_opened');
  const closed = new Set(history.filter(row => row.action === 'registration.dispute_closed').map(row => row.diff.stripeDisputeId));
  const own = opened.find(row => row.diff.stripeDisputeId === id);
  const durable = audit.diff.invoiceFunded === true;
  if ((!durable && status === 'CANCELLED') || closed.has(id)) return null;
  if (audit.action === 'registration.dispute_opened') {
    if (own) return null;
    const blocker = opened.find(row => !closed.has(row.diff.stripeDisputeId));
    audit.diff.disputeRestoreId = blocker?.diff.disputeRestoreId ?? blocker?.diff.stripeDisputeId ?? id;
    return status === 'CANCELLED' ? status : 'DISPUTED';
  }
  if (!own) return durable && status === 'CANCELLED' ? status : null;
  if (status !== 'DISPUTED' && !(durable && status === 'CANCELLED')) return null;
  if (opened.some(row => row.diff.stripeDisputeId !== id && !closed.has(row.diff.stripeDisputeId))) return status;
  if (audit.diff.outcome !== 'won' || history.some(row => row.action === 'registration.dispute_closed' && row.diff.outcome !== 'won')) return 'CANCELLED';
  let root = opened.find(row => row.diff.stripeDisputeId === (own.diff.disputeRestoreId ?? id)) ?? own;
  if (durable && root.diff.previousStatus === 'CANCELLED') { const prior = paymentRestorationAudit(history); if (!prior) return status; root = prior; }
  if (durable && paymentRestorationAudit(history)?.diff.status !== status) return status;
  audit.diff.restoresAuditId = root.id;
  return (['CONFIRMED', 'CHECKED_IN', 'GROUP_RESERVED'].includes(String(root.diff.previousStatus)) ? root.diff.previousStatus : 'CONFIRMED') as RegistrationStatus;
}

/** Audit-only events cannot erase a dispute or a later organizer cancellation. */
export function disputeBlocksRestoration(history: PaymentAuditRecord[]) {
  const closed = history.filter(row => row.action === 'registration.dispute_closed');
  return closed.some(row => row.diff.outcome !== 'won') || history.some(row => row.action === 'registration.dispute_opened' && !closed.some(close => close.diff.stripeDisputeId === row.diff.stripeDisputeId));
}
export function paymentRestorationAudit(history: PaymentAuditRecord[]) {
  const latest = history.find(row => typeof row.diff?.status === 'string' && (row.diff.status !== row.diff.previousStatus || row.action === 'registration.cancel'));
  return latest && ['registration.external_refund', 'registration.dispute_opened'].includes(latest.action) && ['CONFIRMED', 'CHECKED_IN', 'GROUP_RESERVED'].includes(String(latest.diff.previousStatus)) ? latest : undefined;
}
