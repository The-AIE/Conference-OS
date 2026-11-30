/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
type ClaimSeatState = {
  claimedAt: Date | string | null;
  revokedAt: Date | string | null;
  registration: { status: string } | null;
  groupOrder: {
    status: string;
    paymentStatus: string;
    claimExpiresAt: Date | string;
  };
};

/** Payment state takes precedence over link state, including links restored by older code. */
export function groupSeatClaimUnavailable(seat: ClaimSeatState): {
  tone: "invalid" | "expired" | "used";
  title: string;
  message: string;
} | null {
  const { groupOrder: order, registration } = seat;
  if (registration?.status === "DISPUTED") {
    return {
      tone: "invalid",
      title: "This seat is frozen during a payment dispute",
      message: "This seat cannot be claimed while the payment dispute is open. A won dispute can restore the seat; contact the event organizer for an update before arranging another ticket.",
    };
  }
  if (
    registration?.status === "CANCELLED" ||
    order.status === "CANCELLED" ||
    order.paymentStatus === "CANCELLED"
  ) {
    return {
      tone: "invalid",
      title: "This seat is cancelled",
      message: "This seat or its group order has been cancelled. It cannot be claimed. Contact the event organizer if you need help with a cancellation or refund.",
    };
  }
  if (seat.claimedAt) {
    return {
      tone: "used",
      title: "This seat was already claimed",
      message: "This invitation link has already been used. Sign in to view your registration if you claimed it.",
    };
  }
  if (
    order.status === "EXPIRED" ||
    order.paymentStatus === "EXPIRED" ||
    new Date(order.claimExpiresAt).getTime() <= Date.now()
  ) {
    return {
      tone: "expired",
      title: "This claim link has expired",
      message: "Contact your group organizer to check whether this seat is still available.",
    };
  }
  if (seat.revokedAt) {
    return {
      tone: "invalid",
      title: "This seat invitation was revoked",
      message: "This invitation has been revoked. Contact your group organizer for help with this seat.",
    };
  }
  if (order.paymentStatus === "PENDING") {
    return {
      tone: "invalid",
      title: "The group order is awaiting payment",
      message: "This seat cannot be claimed until payment is complete. Contact your group organizer for an update.",
    };
  }
  if (
    registration?.status !== "GROUP_RESERVED" ||
    order.status !== "ACTIVE" ||
    order.paymentStatus !== "PAID"
  ) {
    return {
      tone: "invalid",
      title: "This seat is unavailable",
      message: "This seat is not available to claim. Contact the event organizer for help.",
    };
  }
  return null;
}
