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
  if (status === 'CANCELLED' || closed.has(id)) return null;
  if (audit.action === 'registration.dispute_opened') {
    if (own) return null;
    const blocker = opened.find(row => !closed.has(row.diff.stripeDisputeId));
    audit.diff.disputeRestoreId = blocker?.diff.disputeRestoreId ?? blocker?.diff.stripeDisputeId ?? id;
    return 'DISPUTED';
  }
  if (status !== 'DISPUTED' || !own) return null;
  if (opened.some(row => row.diff.stripeDisputeId !== id && !closed.has(row.diff.stripeDisputeId))) return 'DISPUTED';
  if (audit.diff.outcome !== 'won' || history.some(row => row.action === 'registration.dispute_closed' && row.diff.outcome !== 'won')) return 'CANCELLED';
  const root = opened.find(row => row.diff.stripeDisputeId === (own.diff.disputeRestoreId ?? id)) ?? own;
  audit.diff.restoresAuditId = root.id;
  return (['CONFIRMED', 'CHECKED_IN', 'GROUP_RESERVED'].includes(String(root.diff.previousStatus)) ? root.diff.previousStatus : 'CONFIRMED') as RegistrationStatus;
}
