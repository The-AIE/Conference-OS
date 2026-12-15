/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma, RegistrationStatus } from "@prisma/client";

export class GroupRestorationOwnershipError extends Error {
  constructor() { super("Group restoration ownership invalid"); }
}

/** The MVCC row version proves only local cancellation ownership, never provider closure. */
export function canReactivateGroupOrder(group: { status: string; paymentStatus: string },
  restore: Record<string, unknown>, version?: string) {
  return restore.groupOrderWasActive === true && group.paymentStatus === "PAID" &&
    (group.status === "ACTIVE" || (group.status === "CANCELLED" && typeof version === "string" &&
      restore.groupOrderCancellationVersion === version));
}
export function canRestoreGroupSeat(seat: { claimedAt: Date | null; revokedAt: Date | null;
  groupOrder: { status: string; paymentStatus: string } }, restore: Record<string, unknown>, version?: string) {
  return seat.claimedAt === null && typeof restore.groupSeatRevokedAt === "string" &&
    seat.revokedAt?.toISOString() === restore.groupSeatRevokedAt && canReactivateGroupOrder(seat.groupOrder, restore, version);
}

/** Call after the registration write, inside the same serializable transaction. */
export async function syncGroupSeatStatus(
  tx: Prisma.TransactionClient,
  registrationId: string,
  status: RegistrationStatus,
  restore?: Record<string, unknown>,
  paymentCancellation = false,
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
    const [current] = await tx.$queryRaw<{ version: string }[]>`
      SELECT xmin::text AS version FROM "GroupOrder" WHERE "id" = ${seat.groupOrderId} FOR UPDATE`;
    const marker = await tx.auditLog.findUnique({ where: { id: `group-payment-cancellation:${seat.groupOrderId}` } });
    const owned = marker?.diff as Record<string, unknown> | null;
    const version = marker?.action === "group.payment_cancellation" && marker.entityType === "GroupOrder" &&
      marker.entityId === seat.groupOrderId && owned?.stripePaymentId === seat.groupOrder.stripePaymentId ? owned.version : undefined;
    if (!canReactivateGroupOrder(seat.groupOrder, { ...restore,
      groupOrderCancellationVersion: restore.groupOrderCancellationVersion ?? version }, current?.version)) throw new GroupRestorationOwnershipError();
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
    if (changed.count === 1) {
      const [current] = await tx.$queryRaw<{ version: string }[]>`
        SELECT xmin::text AS version FROM "GroupOrder" WHERE "id" = ${seat.groupOrderId}`;
      evidence.groupOrderCancellationVersion = current.version;
      if (paymentCancellation) {
        const id = `group-payment-cancellation:${seat.groupOrderId}`;
        const diff = { version: current.version, stripePaymentId: seat.groupOrder.stripePaymentId };
        await tx.auditLog.upsert({ where: { id }, update: { diff }, create: { id, actorType: "SYSTEM", actorId: "stripe",
          action: "group.payment_cancellation", entityType: "GroupOrder", entityId: seat.groupOrderId, diff } });
      }
    }
  } else if (restore?.groupOrderWasActive === true) {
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
