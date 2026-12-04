/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma, RegistrationStatus } from "@prisma/client";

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
  } else if (restore && typeof restore.groupSeatRevokedAt === "string") {
    await tx.groupSeat.updateMany({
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
    await tx.groupOrder.updateMany({
      where: { id: seat.groupOrderId, status: "ACTIVE" },
      data: { status: "CANCELLED" },
    });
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
