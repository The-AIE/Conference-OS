/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma, type RegistrationStatus } from "@prisma/client";

/** Audited transitions survive benign row updates and pre-deploy cancellations. */
export async function refundOwnedGroupCancellations(tx: Prisma.TransactionClient, groupOrderIds: string[]) {
  const latest = await tx.$queryRaw<{ groupOrderId: string; action: string; owned: boolean }[]>`
    SELECT DISTINCT ON (s."groupOrderId") s."groupOrderId", a."action", (a."diff"->>'groupOrderWasActive' = 'true' AND a."diff"->>'stripePaymentId' = g."stripePaymentId"
      AND a."diff"->>'eventId' = g."eventId") AS owned
    FROM "AuditLog" a JOIN "GroupSeat" s ON s."registrationId" = a."entityId" JOIN "GroupOrder" g ON g."id" = s."groupOrderId"
    WHERE s."groupOrderId" IN (${Prisma.join(groupOrderIds)}) AND a."entityType" = 'Registration'
      AND (a."action" = 'registration.cancel' OR a."diff"->>'status' = 'CANCELLED')
    ORDER BY s."groupOrderId", a."createdAt" DESC, a."id" DESC`;
  return new Set(latest.filter(row => row.action === "registration.external_refund" && row.owned === true).map(row => row.groupOrderId));
}
export function canReactivateGroupOrder(group: { status: string; paymentStatus: string },
  restore: Record<string, unknown>, owned = false) {
  return restore.groupOrderWasActive === true && group.paymentStatus === "PAID" &&
    (group.status === "ACTIVE" || (group.status === "CANCELLED" && owned));
}
/** Call after the registration write, inside the same serializable transaction. */
export async function syncGroupSeatStatus(
  tx: Prisma.TransactionClient,
  registrationId: string,
  status: RegistrationStatus,
  restore?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const seat = await tx.groupSeat.findUnique({
    where: { registrationId },
    include: { groupOrder: true },
  });
  if (!seat) return {};

  const evidence: Record<string, unknown> = {
    groupOrderWasActive: seat.groupOrder.status === "ACTIVE",
  };
  if (status === "CANCELLED" || status === "DISPUTED") {
    const revokedAt = new Date();
    const revoked = await tx.groupSeat.updateMany({
      where: { id: seat.id, claimedAt: null, revokedAt: null },
      data: { revokedAt },
    });
    // Only this transition's new revocation may be undone by its restoration.
    if (revoked.count === 1)
      evidence.groupSeatRevokedAt = revokedAt.toISOString();
  } else if (restore) {
    // Legacy restoration can restore a claimed registration or retain an independent
    // manual revocation. Only the exact revocation owned by this transition is cleared.
    if (typeof restore.groupSeatRevokedAt === "string") await tx.groupSeat.updateMany({
      where: {
        id: seat.id,
        claimedAt: null,
        revokedAt: new Date(restore.groupSeatRevokedAt),
      },
      data: { revokedAt: null },
    });
  }

  const remaining = await tx.groupSeat.count({
    where: {
      groupOrderId: seat.groupOrderId,
      registration: { status: { not: "CANCELLED" } },
    },
  });
  if (remaining === 0) {
    const changed = await tx.groupOrder.updateMany({
      where: { id: seat.groupOrderId, status: "ACTIVE" },
      data: { status: "CANCELLED" },
    });
    if (changed.count === 1) evidence.groupOrderCancelled = true;
  } else if (restore && seat.groupOrder.status === "CANCELLED") {
    const owned = (await refundOwnedGroupCancellations(tx, [seat.groupOrderId])).has(seat.groupOrderId);
    if (!canReactivateGroupOrder(seat.groupOrder, restore, owned)) {
      return { ...evidence, groupReactivation: "manual_review", groupOrderId: seat.groupOrderId,
        groupStatus: seat.groupOrder.status, groupPaymentStatus: seat.groupOrder.paymentStatus };
    }
    await tx.groupOrder.updateMany({
      where: {
        id: seat.groupOrderId,
        status: "CANCELLED",
        paymentStatus: "PAID",
      },
      data: { status: "ACTIVE" },
    });
  }
  // PAID records receipt of payment; neither an organizer cancellation nor a
  // dispute establishes a refund. Claim eligibility also requires ACTIVE and GROUP_RESERVED.
  return evidence;
}

export async function recordGroupRestorationReview(tx: Prisma.TransactionClient,
  audit: Prisma.AuditLogCreateInput, evidence: Record<string, unknown>) {
  const diff = audit.diff as Prisma.JsonObject;
  const id = `group-restoration-review:${audit.action}:${diff.restoresAuditId}`;
  await tx.auditLog.upsert({ where: { id }, update: {}, create: { ...audit, id,
    action: "registration.restoration_review", diff: { ...diff, ...evidence,
      outcomeId: id, inventory: "unproven", disposition: "manual_review", reason: "group_ownership" } as Prisma.InputJsonObject,
  } });
}
