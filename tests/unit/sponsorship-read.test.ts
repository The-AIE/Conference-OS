/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sponsorTierFindMany: vi.fn(),
  sponsorAddOnFindMany: vi.fn(),
  sponsorInventoryCommitmentFindMany: vi.fn(),
  eventSponsorFindUnique: vi.fn(),
  eventSponsorFindUniqueOrThrow: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  boothSpaceFindMany: vi.fn(),
  sponsorCompTicketFindUnique: vi.fn(),
  sponsorCompTicketFindMany: vi.fn(),
  openContractUrl: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    sponsorTier: { findMany: mocks.sponsorTierFindMany },
    sponsorAddOn: { findMany: mocks.sponsorAddOnFindMany },
    sponsorInventoryCommitment: {
      findMany: mocks.sponsorInventoryCommitmentFindMany,
    },
    eventSponsor: {
      findUnique: mocks.eventSponsorFindUnique,
      findUniqueOrThrow: mocks.eventSponsorFindUniqueOrThrow,
      findMany: mocks.eventSponsorFindMany,
    },
    boothSpace: { findMany: mocks.boothSpaceFindMany },
    sponsorCompTicket: {
      findUnique: mocks.sponsorCompTicketFindUnique,
      findMany: mocks.sponsorCompTicketFindMany,
    },
  },
}));

vi.mock("@/lib/event-sponsor-contract-encryption", () => ({
  withOpenedEventSponsorContractUrl: mocks.openContractUrl,
}));

import { hashCompClaimToken } from "@/lib/sponsor-comp-tickets";
import {
  activeBoothFor,
  boothAvailability,
  findCompTicketByClaimToken,
  getCompTicketUsage,
  getCompTicketUsageByEvent,
  getEventSponsorWithContractUrl,
  getSponsorshipInventory,
  listBoothsForSponsor,
} from "@/lib/services/sponsorship-read";

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-29T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("sponsorship read boundary queries", () => {
  it("loads inventory sources and preserves the established revenue DTO", async () => {
    mocks.sponsorTierFindMany.mockResolvedValue([
      { id: "tier_1", name: "Gold", price: 1000, maxSponsors: 4 },
    ]);
    mocks.sponsorAddOnFindMany.mockResolvedValue([
      { id: "addon_1", name: "Lanyard", price: 250, inventory: 2 },
    ]);
    mocks.sponsorInventoryCommitmentFindMany.mockResolvedValue([
      { itemKind: "TIER", itemId: "tier_1", committed: 2 },
      { itemKind: "ADDON", itemId: "addon_1", committed: 1 },
    ]);

    const result = await getSponsorshipInventory("event_1");

    expect(mocks.sponsorTierFindMany).toHaveBeenCalledWith({
      where: { eventId: "event_1", kind: "LEVEL" },
      orderBy: { displayOrder: "asc" },
      select: { id: true, name: true, price: true, maxSponsors: true },
    });
    expect(mocks.sponsorAddOnFindMany).toHaveBeenCalledWith({
      where: { eventId: "event_1", isActive: true },
      orderBy: { displayOrder: "asc" },
      select: { id: true, name: true, price: true, inventory: true },
    });
    expect(result).toMatchObject({
      items: [
        {
          itemKind: "TIER",
          itemId: "tier_1",
          committed: 2,
          remaining: 2,
          committedRevenue: 2000,
          potentialRevenue: 4000,
        },
        {
          itemKind: "ADDON",
          itemId: "addon_1",
          committed: 1,
          remaining: 1,
          committedRevenue: 250,
          potentialRevenue: 500,
        },
      ],
      kpis: {
        totalCommittedRevenue: 2250,
        totalPotentialRevenue: 4500,
        remainingOpportunity: 2250,
        soldThroughPct: 0.5,
      },
    });
  });

  it("filters sponsor booths by lifecycle, size, and tier without mutating", async () => {
    mocks.eventSponsorFindUniqueOrThrow.mockResolvedValue({
      eventId: "event_1",
      tierId: "tier_1",
      tier: { boothSizeOptions: ["10x10"], eventId: "event_1", boothIncluded: true },
    });
    mocks.boothSpaceFindMany.mockResolvedValue([
      {
        id: "available",
        eventId: "event_1",
        sizeLabel: "10x10",
        boothNumber: "1",
        status: "AVAILABLE",
        heldUntil: null,
        tierIds: [],
      },
      {
        id: "expired-hold",
        eventId: "event_1",
        sizeLabel: "10x10",
        boothNumber: "2",
        status: "HELD",
        heldUntil: new Date("2026-08-29T11:00:00Z"),
        tierIds: ["tier_1"],
      },
      {
        id: "wrong-size",
        eventId: "event_1",
        sizeLabel: "20x20",
        boothNumber: "3",
        status: "AVAILABLE",
        heldUntil: null,
        tierIds: [],
      },
      {
        id: "blocked",
        eventId: "event_1",
        sizeLabel: "10x10",
        boothNumber: "4",
        status: "BLOCKED",
        heldUntil: null,
        tierIds: [],
      },
    ]);

    const result = await listBoothsForSponsor("event_sponsor_1");

    expect(mocks.boothSpaceFindMany).toHaveBeenCalledWith({
      where: { eventId: "event_1" },
      orderBy: [{ sizeLabel: "asc" }, { boothNumber: "asc" }],
    });
    expect(result.map(({ id, isFree }) => ({ id, isFree }))).toEqual([
      { id: "available", isFree: true },
      { id: "expired-hold", isFree: true },
    ]);
  });

  it("summarizes booth availability with expired holds available", async () => {
    mocks.boothSpaceFindMany.mockResolvedValue([
      { sizeLabel: "10x10", status: "AVAILABLE", heldUntil: null },
      {
        sizeLabel: "10x10",
        status: "HELD",
        heldUntil: new Date("2026-08-29T11:00:00Z"),
      },
      {
        sizeLabel: "10x10",
        status: "HELD",
        heldUntil: new Date("2026-08-29T13:00:00Z"),
      },
      { sizeLabel: "20x20", status: "RETIRED", heldUntil: null },
    ]);

    await expect(boothAvailability("event_1")).resolves.toEqual({
      "10x10": { total: 3, available: 2 },
    });
    expect(mocks.boothSpaceFindMany).toHaveBeenCalledWith({
      where: { eventId: "event_1" },
    });
  });

  it("selects an assigned or unexpired held booth as active", () => {
    const booths = [
      {
        id: "expired",
        status: "HELD",
        heldUntil: new Date("2026-08-29T11:00:00Z"),
      },
      { id: "available", status: "AVAILABLE", heldUntil: null },
      {
        id: "active-hold",
        status: "HELD",
        heldUntil: new Date("2026-08-29T13:00:00Z"),
      },
      { id: "assigned", status: "ASSIGNED", heldUntil: null },
    ];

    expect(activeBoothFor(booths)?.id).toBe("active-hold");
    expect(
      activeBoothFor([
        { id: "available", status: "AVAILABLE", heldUntil: null },
        { id: "assigned", status: "ASSIGNED", heldUntil: null },
      ])?.id,
    ).toBe("assigned");
  });

  it("opens the contract URL only after the read and preserves null", async () => {
    const stored = { id: "event_sponsor_1", contractUrl: "sealed:v1:payload" };
    const opened = { ...stored, contractUrl: "https://example.test/contract" };
    mocks.eventSponsorFindUnique
      .mockResolvedValueOnce(stored)
      .mockResolvedValueOnce(null);
    mocks.openContractUrl.mockReturnValue(opened);

    await expect(
      getEventSponsorWithContractUrl("event_sponsor_1"),
    ).resolves.toBe(opened);
    expect(mocks.openContractUrl).toHaveBeenCalledWith(stored);
    await expect(getEventSponsorWithContractUrl("missing")).resolves.toBeNull();
    expect(mocks.openContractUrl).toHaveBeenCalledTimes(1);
  });

  it("preserves comp usage and rejects malformed claim tokens before querying", async () => {
    mocks.eventSponsorFindUnique.mockResolvedValue({
      id: "event_sponsor_1",
      eventId: "event_1",
      customBenefits: { compTicketAllotment: 4.9 },
      tier: { ticketsIncluded: 2 },
      event: { slug: "example-conf-2026" },
    });
    mocks.sponsorCompTicketFindMany.mockResolvedValue([
      { status: "CLAIMED" },
      { status: "SENT" },
      { status: "REVOKED" },
    ]);

    await expect(getCompTicketUsage("event_sponsor_1")).resolves.toMatchObject({
      eventSponsorId: "event_sponsor_1",
      eventId: "event_1",
      eventSlug: "example-conf-2026",
      tierTicketsIncluded: 2,
      overrideAllotment: 4,
      allotment: 4,
      used: 2,
      claimed: 1,
      open: 1,
      revoked: 1,
      remaining: 2,
    });

    await expect(findCompTicketByClaimToken("bad-token")).resolves.toBeNull();
    expect(mocks.sponsorCompTicketFindUnique).not.toHaveBeenCalled();

    const token = "a".repeat(43);
    mocks.sponsorCompTicketFindUnique.mockResolvedValue({ id: "ticket_1" });
    await expect(findCompTicketByClaimToken(token)).resolves.toEqual({
      id: "ticket_1",
    });
    expect(mocks.sponsorCompTicketFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { claimTokenHash: hashCompClaimToken(token) },
      }),
    );
  });

  it("batches comp usage by event with tier defaults and sponsor overrides", async () => {
    mocks.eventSponsorFindMany.mockResolvedValue([
      {
        id: "default",
        customBenefits: null,
        tier: { ticketsIncluded: 3 },
        compTickets: [{ status: "CLAIMED" }],
      },
      {
        id: "override",
        customBenefits: { compTicketAllotment: 5.9 },
        tier: { ticketsIncluded: 2 },
        compTickets: [{ status: "SENT" }, { status: "REVOKED" }],
      },
    ]);

    const result = await getCompTicketUsageByEvent("event_1");

    expect(mocks.eventSponsorFindMany).toHaveBeenCalledWith({
      where: { eventId: "event_1" },
      select: {
        id: true,
        notes: true,
        customBenefits: true,
        tier: { select: { ticketsIncluded: true } },
        compTickets: { select: { status: true } },
      },
    });
    expect(result.get("default")).toMatchObject({
      allotment: 3,
      used: 1,
      claimed: 1,
      remaining: 2,
      tierTicketsIncluded: 3,
      overrideAllotment: null,
    });
    expect(result.get("override")).toMatchObject({
      allotment: 5,
      used: 1,
      open: 1,
      revoked: 1,
      remaining: 4,
      tierTicketsIncluded: 2,
      overrideAllotment: 5,
    });
  });

  it("keeps ordinary sponsor usage when the partner budget read fails", async () => {
    mocks.eventSponsorFindMany.mockResolvedValue([
      {
        id: "gold",
        notes: null,
        customBenefits: null,
        tier: { ticketsIncluded: 3 },
        compTickets: [{ status: "CLAIMED" }],
      },
      {
        id: "partner",
        notes: "[cos:communityPartner affiliateOrgId=org-1 eventSponsorId=partner]",
        customBenefits: null,
        tier: { ticketsIncluded: 0 },
        compTickets: [{ status: "SENT" }],
      },
    ]);

    const result = await getCompTicketUsageByEvent("event_1");

    expect(result.get("gold")).toMatchObject({
      allotment: 3,
      used: 1,
      remaining: 2,
    });
    expect(result.get("partner")).toMatchObject({
      allotment: 0,
      used: 1,
      remaining: 0,
    });
  });
});
