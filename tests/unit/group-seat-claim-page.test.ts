/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ seat: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: {
  event: { findUnique: vi.fn().mockResolvedValue({ name: "Summit", slug: "summit" }) },
  groupSeat: { findUnique: mocks.seat },
} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/app/(public)/events/[eventSlug]/register/group/actions", () => ({ claimGroupSeat: vi.fn() }));
import Page from "@/app/(public)/events/[eventSlug]/register/group/claim/[claimToken]/page";
import Client from "@/app/(public)/events/[eventSlug]/register/group/claim/[claimToken]/claim-client";

function fixture(status = "GROUP_RESERVED", orderStatus = "ACTIVE", paymentStatus = "PAID", revoked = false) {
  return {
    claimToken: "invitation", claimedAt: null as string | null,
    revokedAt: revoked ? "2026-01-01T00:00:00Z" : null,
    registration: { status } as { status: string } | null,
    groupOrder: {
      status: orderStatus, paymentStatus, claimExpiresAt: "2099-01-01T00:00:00Z",
      ticketTypeId: "pass", ticketType: { name: "Pass" },
      event: { slug: "summit", name: "Summit", registrationQuestions: [] },
    },
  };
}

beforeEach(() => vi.clearAllMocks());

const cancelled = ["This seat is cancelled", "This seat or its group order has been cancelled. It cannot be claimed. Contact the event organizer if you need help with a cancellation or refund."];
const disputed = ["This seat is frozen during a payment dispute", "This seat cannot be claimed while the payment dispute is open. A won dispute can restore the seat; contact the event organizer for an update before arranging another ticket."];
const unavailable = ["This seat is unavailable", "This seat is not available to claim. Contact the event organizer for help."];
const expired = ["This claim link has expired", "Contact your group organizer to check whether this seat is still available."];

it.each([
  ["organizer revoked", fixture("GROUP_RESERVED", "ACTIVE", "PAID", true), ["This seat invitation was revoked", "Your group organizer revoked this invitation. Contact them if you still need access to this seat."]],
  ["refunded", fixture("CANCELLED", "CANCELLED", "PAID", true), cancelled],
  ["legacy refund restored", fixture("CANCELLED", "CANCELLED", "PAID"), cancelled],
  ["partial refund", fixture("CANCELLED", "ACTIVE", "PAID", true), cancelled],
  ["disputed", fixture("DISPUTED", "ACTIVE", "PAID", true), disputed],
  ["legacy dispute restored", fixture("DISPUTED"), disputed],
  ["awaiting payment", fixture("PENDING", "PENDING", "PENDING"), ["The group order is awaiting payment", "This seat cannot be claimed until payment is complete. Contact your group organizer for an update."]],
  ["cancelled order", fixture("GROUP_RESERVED", "CANCELLED"), cancelled],
  ["cancelled payment", fixture("GROUP_RESERVED", "ACTIVE", "CANCELLED"), cancelled],
  ["expired order", fixture("GROUP_RESERVED", "EXPIRED"), expired],
  ["expired payment", fixture("GROUP_RESERVED", "ACTIVE", "EXPIRED"), expired],
  ["missing registration", { ...fixture(), registration: null }, unavailable],
  ["not reserved", fixture("CONFIRMED"), unavailable],
  ["expired link", { ...fixture(), groupOrder: { ...fixture().groupOrder, claimExpiresAt: "2000-01-01T00:00:00Z" } }, expired],
  ["already claimed", { ...fixture("CONFIRMED"), claimedAt: "2026-01-01T00:00:00Z" }, ["This seat was already claimed", "This invitation link has already been used. Sign in to view your registration if you claimed it."]],
  ["claimed then cancelled", { ...fixture("CANCELLED"), claimedAt: "2026-01-01T00:00:00Z" }, cancelled],
] as const)("renders truthful full copy and no form for %s on server and client", async (_label, seat, copy) => {
  mocks.seat.mockResolvedValue(seat);
  for (const html of [
    renderToStaticMarkup(await Page({ params: Promise.resolve({ eventSlug: "summit", claimToken: "invitation" }) })),
    renderToStaticMarkup(createElement(Client, { seat })),
  ]) {
    expect(html).toContain(`>${copy[0]}</h1>`);
    expect(html).toContain(`>${copy[1]}</p>`);
    expect(html).not.toContain("<form");
  }
});

it("loads registration and payment status and offers the form only for a paid reserved seat", async () => {
  mocks.seat.mockResolvedValue(fixture());
  const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ eventSlug: "summit", claimToken: "invitation" }) }));
  expect(mocks.seat).toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({
    registration: { select: { status: true } },
    groupOrder: expect.objectContaining({ select: expect.objectContaining({ status: true, paymentStatus: true }) }),
  }) }));
  expect(html).toContain(">Claim your Pass seat</h1>");
  expect(html).toContain("<form");
  expect(html).toContain(">Claim seat</button>");
});
