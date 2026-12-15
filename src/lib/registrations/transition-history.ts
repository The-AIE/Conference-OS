/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from "@prisma/client";

/** Select before checking ownership: a later foreign or malformed transition still supersedes. */
export async function latestRegistrationTransitions(tx: Prisma.TransactionClient, ids: string[]) {
  if (!ids.length) return [];
  return tx.$queryRaw<{ id: string; action: string; entityId: string; diff: Prisma.JsonValue }[]>`
    SELECT DISTINCT ON ("entityId") "id", "action", "entityId",
      jsonb_strip_nulls(jsonb_build_object(
        'captureId', "diff"->'captureId', 'stripePaymentId', "diff"->'stripePaymentId', 'eventId', "diff"->'eventId',
        'stripeRefundId', "diff"->'stripeRefundId', 'previousStatus', "diff"->'previousStatus', 'status', "diff"->'status',
        'groupSeatRevokedAt', "diff"->'groupSeatRevokedAt', 'groupOrderWasActive', "diff"->'groupOrderWasActive',
        'groupOrderCancellationVersion', "diff"->'groupOrderCancellationVersion')) AS "diff"
    FROM "AuditLog" WHERE "entityType" = 'Registration' AND "entityId" IN (${Prisma.join(ids)})
      AND ("action" = 'registration.cancel' OR ("diff" ? 'status' AND
        (jsonb_typeof("diff"->'status') IS DISTINCT FROM 'string' OR
         ("diff"->'previousStatus') IS DISTINCT FROM ("diff"->'status'))))
    ORDER BY "entityId", "createdAt" DESC, "id" DESC`;
}
